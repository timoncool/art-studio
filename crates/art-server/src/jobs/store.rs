//! The persistent record of a project's latest job: `workspace/<pid>/job.json`. Written BEFORE the job is queued (a
//! job that cannot be saved does not run), the stage is updated along the way and the terminal state at the end.
//! After a restart an unfinished record becomes `interrupted`; POST /projects/{pid}/resume queues the same kind with
//! the same arguments on the same project.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;

pub const FILE: &str = "job.json";

pub const STATE_QUEUED: &str = "queued";
pub const STATE_RUNNING: &str = "running";
pub const STATE_FAILED: &str = "failed";
pub const STATE_INTERRUPTED: &str = "interrupted";
pub const STATE_DONE: &str = "done";
pub const STATE_CANCELLED: &str = "cancelled";

/// Код ошибки для UI (текст по коду переводит фронт) + исходный текст для «Подробностей».
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct JobError {
    pub code: String,
    pub text: String,
}

impl JobError {
    /// The code for a job body's message; the ENGINE_STUCK prefix marks an engine that stopped answering.
    pub fn from_message(msg: &str) -> Self {
        let code = if msg.starts_with("ENGINE_STUCK") { "engine_stuck" } else { "failed" };
        JobError { code: code.into(), text: msg.to_string() }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct JobRecord {
    pub kind: String,
    #[serde(default)]
    pub args: Value,
    pub state: String,
    #[serde(default)]
    pub stage: String,
    #[serde(default)]
    pub error: Option<JobError>,
    #[serde(default)]
    pub job_id: String,
    /// Сколько раз джобу продолжали после сбоя/прерывания.
    #[serde(default)]
    pub resumes: u32,
    /// What a finished job answered: a task finds the work of a unit that was done before a restart here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    pub started_at: u64,
    pub updated_at: u64,
}

impl JobRecord {
    /// Можно ли продолжить: джоба не дошла до конца.
    pub fn resumable(&self) -> bool {
        matches!(self.state.as_str(), STATE_FAILED | STATE_INTERRUPTED | STATE_CANCELLED)
    }
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Прочитать job.json. Нет файла — Ok(None); битый файл — ошибка с причиной.
pub fn read(dir: &Path) -> Result<Option<JobRecord>, String> {
    let p = dir.join(FILE);
    let text = match std::fs::read_to_string(&p) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(t!("common-read", path = p.display().to_string(), error = e.to_string())),
    };
    serde_json::from_str(&text)
        .map(Some)
        .map_err(|e| t!("common-parse", path = p.display().to_string(), error = e.to_string()))
}

fn write(dir: &Path, rec: &JobRecord) -> Result<(), String> {
    let body = serde_json::to_vec_pretty(rec).map_err(|e| t!("jobs-serialize-record", error = e.to_string()))?;
    dub_core::atomic::write(&dir.join(FILE), &body)
}

/// Новая запись перед постановкой в очередь. Счётчик продолжений переносится с прошлой записи того
/// же вида, если она была незавершённой.
pub fn write_queued(dir: &Path, kind: &str, args: &Value, job_id: &str) -> Result<(), String> {
    let _held = record_writes();
    let now = now_secs();
    let resumes = match read(dir) {
        Ok(Some(prev)) if prev.kind == kind && prev.resumable() => prev.resumes + 1,
        _ => 0,
    };
    write(
        dir,
        &JobRecord {
            kind: kind.to_string(),
            args: args.clone(),
            state: STATE_QUEUED.into(),
            stage: String::new(),
            error: None,
            job_id: job_id.to_string(),
            resumes,
            result: None,
            started_at: now,
            updated_at: now,
        },
    )
}

/// Держится от чтения job.json до записи обратно: постановка следующей джобы проекта не вклинивается
/// между проверкой хозяина записи и её обновлением.
fn record_writes() -> std::sync::MutexGuard<'static, ()> {
    static WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());
    WRITES.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Read-modify-write записи. Нет записи — ошибка (обновлять нечего).
pub fn update(dir: &Path, f: impl FnOnce(&mut JobRecord)) -> Result<(), String> {
    let _held = record_writes();
    let mut rec = read(dir)?.ok_or_else(|| t!("jobs-record-missing", file = FILE, dir = dir.display().to_string()))?;
    f(&mut rec);
    rec.updated_at = now_secs();
    write(dir, &rec)
}

/// Обновить запись джобы `job_id`. Если job.json уже принадлежит более новой джобе проекта (другой
/// класс поставлен следом), запись не трогаем: job.json — всегда последняя джоба проекта.
pub fn update_owned(dir: &Path, job_id: &str, f: impl FnOnce(&mut JobRecord)) -> Result<(), String> {
    let _held = record_writes();
    match read(dir)? {
        Some(mut rec) if rec.job_id == job_id => {
            f(&mut rec);
            rec.updated_at = now_secs();
            write(dir, &rec)
        }
        Some(_) => Ok(()),
        None => Err(t!("jobs-record-missing", file = FILE, dir = dir.display().to_string())),
    }
}

/// При старте сервиса: незавершённые (queued/running) записи всех проектов -> interrupted.
pub fn recover(workspace: &Path) -> usize {
    let Ok(rd) = std::fs::read_dir(workspace) else {
        return 0;
    };
    let mut n = 0;
    for e in rd.flatten() {
        let dir = e.path();
        if !dir.is_dir() {
            continue;
        }
        match read(&dir) {
            Ok(Some(rec)) if rec.state == STATE_QUEUED || rec.state == STATE_RUNNING => {
                let res = update(&dir, |r| {
                    r.state = STATE_INTERRUPTED.into();
                    r.error = Some(JobError {
                        code: "interrupted".into(),
                        text: String::new(),
                    });
                });
                match res {
                    Ok(()) => n += 1,
                    Err(e) => eprintln!("[jobs] recover {}: {e}", dir.display()),
                }
            }
            Ok(_) => {}
            Err(e) => eprintln!("[jobs] recover {}: {e}", dir.display()),
        }
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tmp_dir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("art_jobstore_{tag}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn batch_recovery_preserves_exact_unit_identities_and_results() {
        let root = tempfile::tempdir().unwrap();
        let batch = root.path().join("tasks").join("t1");
        let units = [
            (0, "j1", STATE_DONE, "saving", Some(json!({ "work": "w1", "seed": 50 })), STATE_DONE),
            (1, "j2", STATE_RUNNING, "sampling", None, STATE_INTERRUPTED),
            (2, "j3", STATE_DONE, "saving", Some(json!({ "work": "w3", "seed": 52 })), STATE_DONE),
            (3, "j4", STATE_QUEUED, "", None, STATE_INTERRUPTED),
        ];
        for (index, job_id, state, stage, result, _) in &units {
            let dir = batch.join(index.to_string());
            std::fs::create_dir_all(&dir).unwrap();
            let args = json!({ "task": "t1", "index": index, "recipe": { "seed": 50 + index } });
            write_queued(&dir, "image", &args, job_id).unwrap();
            if *state != STATE_QUEUED {
                update(&dir, |record| {
                    record.state = (*state).into();
                    record.stage = (*stage).into();
                    record.result = result.clone();
                })
                .unwrap();
            }
        }

        for expected_count in [2, 0] {
            assert_eq!(recover(&batch), expected_count);
            for (index, job_id, _, stage, result, expected_state) in &units {
                let record = read(&batch.join(index.to_string())).unwrap().unwrap();
                assert_eq!(record.job_id, *job_id, "unit {index}");
                assert_eq!(record.kind, "image", "unit {index}");
                assert_eq!(
                    record.args,
                    json!({ "task": "t1", "index": index, "recipe": { "seed": 50 + index } }),
                    "unit {index}"
                );
                assert_eq!(record.state, *expected_state, "unit {index}");
                assert_eq!(record.stage, *stage, "unit {index}");
                assert_eq!(record.result.as_ref(), result.as_ref(), "unit {index}");
                let interrupted = *expected_state == STATE_INTERRUPTED;
                assert_eq!(record.resumable(), interrupted, "unit {index}");
                assert_eq!(
                    record.error,
                    interrupted.then(|| JobError { code: "interrupted".into(), text: String::new() }),
                    "unit {index}"
                );
            }
        }
    }

    #[test]
    fn interrupted_analysis_preserves_speaker_count_when_requeued() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("project");
        std::fs::create_dir(&dir).unwrap();
        let args = json!({ "speaker_count": "8", "mode": "transcribe", "src_lang": "ru", "tgt_lang": "ru" });
        write_queued(&dir, "analyze", &args, "first").unwrap();
        update(&dir, |r| r.state = STATE_RUNNING.into()).unwrap();
        assert_eq!(recover(root.path()), 1);
        let interrupted = read(&dir).unwrap().unwrap();
        assert!(interrupted.resumable());
        assert_eq!(interrupted.args, args);
        write_queued(&dir, &interrupted.kind, &interrupted.args, "resumed").unwrap();
        let resumed = read(&dir).unwrap().unwrap();
        assert_eq!(resumed.kind, "analyze");
        assert_eq!(resumed.args["speaker_count"], "8");
        assert_eq!(resumed.args, args);
        assert_eq!(resumed.resumes, 1);
    }

    #[test]
    fn resume_counter_carries_over_same_kind() {
        let d = tmp_dir("resumes");
        write_queued(&d, "render", &json!({}), "j1").unwrap();
        update(&d, |r| r.state = STATE_FAILED.into()).unwrap();
        write_queued(&d, "render", &json!({}), "j2").unwrap();
        assert_eq!(read(&d).unwrap().unwrap().resumes, 1);
        write_queued(&d, "remix", &json!({}), "j3").unwrap();
        assert_eq!(read(&d).unwrap().unwrap().resumes, 0);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn older_job_does_not_overwrite_newer_record() {
        let d = tmp_dir("owned");
        write_queued(&d, "analyze", &json!({}), "old").unwrap();
        write_queued(&d, "image", &json!({}), "new").unwrap();
        update_owned(&d, "old", |r| r.state = STATE_DONE.into()).unwrap();
        let r = read(&d).unwrap().unwrap();
        assert_eq!((r.kind.as_str(), r.state.as_str()), ("image", STATE_QUEUED));
        update_owned(&d, "new", |r| r.state = STATE_RUNNING.into()).unwrap();
        assert_eq!(read(&d).unwrap().unwrap().state, STATE_RUNNING);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn broken_file_is_an_error_not_none() {
        let d = tmp_dir("broken");
        std::fs::write(d.join(FILE), b"{not json").unwrap();
        assert!(read(&d).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }
}
