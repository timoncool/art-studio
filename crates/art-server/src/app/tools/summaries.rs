//! Compact status, job waiting and result shaping for application tools.

use super::*;

// ---------------------------------------------------------------- jobs

/// A job that ended, one way or the other; any other status is still at work.
pub(super) const FINISHED: &[&str] = &["done", "error", "failed", "cancelled", "abandoned", "interrupted"];

pub(super) fn finished(job: &Value) -> bool {
    job["status"].as_str().is_some_and(|status| FINISHED.contains(&status))
}

/// The rows of GET /jobs: its list, bare or under "jobs".
pub(super) fn job_rows(listed: &Value) -> Result<Vec<Value>, String> {
    listed
        .as_array()
        .or_else(|| listed.get("jobs").and_then(Value::as_array))
        .cloned()
        .ok_or_else(|| {
            format!(
                "GET /jobs answered no list of jobs: {}",
                listed.to_string().chars().take(200).collect::<String>()
            )
        })
}

/// A job as an agent follows it: what it is, where it got, what it made.
pub(super) fn compact_job(job: &Value) -> Value {
    let mut row = json!({
        "id": job.get("id").or_else(|| job.get("job_id")).cloned().unwrap_or(Value::Null),
        "kind": job["kind"], "pid": job["pid"], "status": job["status"],
        "stage": job["stage"], "msg": job["msg"], "pct": job["pct"],
    });
    if !job["position"].is_null() {
        row["position"] = job["position"].clone();
    }
    if !job["result"].is_null() {
        row["result"] = job["result"].clone();
    }
    if !job["error"].is_null() {
        row["error"] = job["error"].clone();
    }
    row
}

/// Where a running job is, in one line.
pub(super) fn describe_job(job: &Value) -> String {
    let text = |key: &str| job[key].as_str().map(str::to_string).unwrap_or_default();
    let pct = job["pct"].as_f64().map(|pct| format!(" {pct:.0}%")).unwrap_or_default();
    format!("{} {} ({}{pct})", text("status"), job["kind"].as_str().unwrap_or("job"), text("stage")).replace(" ()", "")
}

/// The required components still missing and whether the set is ready.
pub(super) fn compact_setup(setup: &Value) -> Value {
    let missing: Vec<Value> = setup["components"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|component| component["installed"] == false && component["requirement"] == "required")
        .map(|component| json!({ "id": component["id"], "name": component["name"], "size": component["size"] }))
        .collect();
    json!({ "ready": setup["ready"], "driver_ok": setup["driverOk"], "download_pending_bytes": setup["downloadPending"], "missing_required": missing })
}

/// Every component in one line: what it is, whether it is there, what it takes.
pub(super) fn compact_models(setup: &Value) -> Value {
    let components: Vec<Value> = setup["components"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|component| {
            json!({
                "id": component["id"], "name": component["name"], "purpose": component["purpose"], "requirement": component["requirement"],
                "installed": component["installed"], "size": component["size"], "on_disk": component["bytesOnDisk"], "vram": component["vram"],
            })
        })
        .collect();
    json!({ "ready": setup["ready"], "driver_ok": setup["driverOk"], "download_pending_bytes": setup["downloadPending"], "components": components })
}

// ---------------------------------------------------------------- answers

/// The OpenRouter key never leaves the studio, and a proxy's password is hidden.
pub(super) fn redact_tool_answer(name: &str, value: Value) -> Value {
    let context = match name {
        "pipeline_create" | "pipeline_get" | "pipeline_update" => RedactionContext::Pipeline,
        "pipelines_list" => RedactionContext::PipelineList,
        _ => RedactionContext::Plain,
    };
    redact(value, context)
}

#[derive(Clone, Copy)]
enum RedactionContext {
    Plain,
    PipelineList,
    Pipeline,
    PipelinePorts,
}

fn redact(value: Value, context: RedactionContext) -> Value {
    use RedactionContext::*;

    match value {
        Value::Object(fields) => {
            let mut clean = serde_json::Map::new();
            for (key, value) in fields {
                match (context, key.as_str()) {
                    (PipelineList, "pipelines") => {
                        clean.insert(key, redact(value, Pipeline));
                    }
                    (Pipeline, "ports") => {
                        clean.insert(key, redact(value, PipelinePorts));
                    }
                    (PipelinePorts, _) => {
                        clean.insert(key, redact(value, Plain));
                    }
                    (_, "or_key") => {
                        let set = value.as_str().is_some_and(|key| !key.trim().is_empty());
                        clean.insert("or_key_set".into(), set.into());
                    }
                    (_, "proxy_url") => {
                        let shown = value
                            .as_str()
                            .map(|url| Value::String(crate::engines::selection::split_proxy_password(url).0))
                            .unwrap_or(value);
                        clean.insert(key, shown);
                    }
                    _ => {
                        clean.insert(key, redact(value, Plain));
                    }
                }
            }
            Value::Object(clean)
        }
        Value::Array(items) => {
            Value::Array(items.into_iter().map(|value| redact(value, context)).collect())
        }
        other => other,
    }
}

/// What an agent is answered: the parts it acts on, unless it asked for every field with response_format
/// detailed.
pub(super) fn shape(name: &str, args: &Value, value: Value) -> Value {
    let detailed = args.get("response_format").and_then(Value::as_str) == Some("detailed");
    match name {
        _ if detailed => value,
        "jobs_list" => match job_rows(&value) {
            Ok(rows) => json!({ "jobs": rows.iter().map(compact_job).collect::<Vec<_>>() }),
            Err(problem) => json!({ "error": problem }),
        },
        "job_get" => compact_job(&value),
        "models_status" => compact_models(&value),
        _ => value,
    }
}

// ---------------------------------------------------------------- waiting

pub(super) async fn status_summary() -> Value {
    let (jobs, setup) = tokio::join!(fetch("/jobs"), fetch("/setup/status"));
    let mut summary = json!({});
    if let Ok(listed) = &jobs {
        if !listed["queue"].is_null() {
            summary["queue"] = listed["queue"].clone();
        }
    }
    match jobs.and_then(|jobs| job_rows(&jobs)) {
        Ok(rows) => {
            let (done, working): (Vec<Value>, Vec<Value>) = rows.into_iter().partition(finished);
            summary["jobs"] = Value::Array(working.iter().map(compact_job).collect());
            summary["finished_jobs"] = Value::Array(done.iter().take(5).map(compact_job).collect());
        }
        Err(problem) => summary["jobs_error"] = problem.into(),
    }
    match setup {
        Ok(setup) => {
            if let Some(download) = download_row(&setup) {
                if let Some(jobs) = summary["jobs"].as_array_mut() {
                    jobs.push(download);
                }
            }
            summary["models"] = compact_setup(&setup);
        }
        Err(problem) => summary["models_error"] = problem.into(),
    }
    summary
}

/// The components download runs beside the job queue: while it goes it is shown and waited for as work of kind
/// download.
pub(super) fn download_row(setup: &Value) -> Option<Value> {
    let active = setup.get("active")?;
    if active["status"] != "downloading" {
        return None;
    }
    let (done, total) = (active["downloaded"].as_f64().unwrap_or(0.0), active["total"].as_f64().unwrap_or(0.0));
    Some(json!({
        "id": active["id"], "kind": "download", "status": "running", "stage": active["phase"],
        "pct": if total > 0.0 { Value::from((done / total * 100.0).round()) } else { Value::Null },
        "components": active["ids"], "waiting_seconds": active["waitingS"],
    }))
}

/// The kinds of work a status summary still has running or waiting.
pub(super) fn busy(summary: &Value) -> Result<Vec<String>, String> {
    if let Some(problem) = summary.get("jobs_error").and_then(Value::as_str) {
        return Err(format!("The studio's jobs cannot be read: {problem}"));
    }
    Ok(summary["jobs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|job| job["status"] != "removed")
        .map(|job| job["kind"].as_str().unwrap_or("unknown").to_string())
        .collect())
}

/// Why waiting would not end: a paused queue takes no new job until it is resumed.
async fn paused_note() -> Result<Option<&'static str>, String> {
    let queue = fetch("/queue").await.map_err(|why| format!("The queue cannot be read: {why}"))?;
    Ok((queue["paused"] == true).then_some("the queue is paused: the jobs that wait do not start until queue_resume"))
}

/// How long one wait holds a call: clients give up on a tool call after about a minute, so a wait answers before
/// that and the agent calls it again.
pub(super) const WAIT_DEFAULT: u64 = 30;
pub(super) const WAIT_LONGEST: u64 = 55;

/// Waits for a job, for one kind of work or for everything, a slice at a time.
pub(super) async fn wait_for(args: &Value) -> Result<Value, String> {
    let seconds = args.get("seconds").and_then(Value::as_u64).unwrap_or(WAIT_DEFAULT).clamp(2, WAIT_LONGEST);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(seconds);
    let job = args.get("job_id").and_then(Value::as_str).map(str::to_string);
    let until = args.get("until").and_then(Value::as_str).unwrap_or("idle").to_string();
    loop {
        let (done, now) = match &job {
            Some(job) => {
                let state = fetch(&format!("/jobs/{}", segment(job)))
                    .await
                    .map_err(|why| format!("No job {job} ({why}): job_id is what a tool that starts work answered; jobs_list shows the jobs."))?;
                if state.get("status").and_then(Value::as_str).is_none() {
                    return Err(format!("The job {job} has no status: {state}"));
                }
                (finished(&state), compact_job(&state))
            }
            None => {
                let summary = status_summary().await;
                let working = busy(&summary)?;
                let done = if until == "idle" { working.is_empty() } else { !working.contains(&until) };
                (done, summary)
            }
        };
        if done {
            return Ok(json!({ "done": true, "state": now }));
        }
        if tokio::time::Instant::now() >= deadline {
            let note = paused_note().await?.unwrap_or("still running; call studio_wait again to keep waiting");
            return Ok(json!({ "done": false, "note": note, "state": now }));
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

/// Tools whose route waits in the graphics card's queue: while a job runs they would wait behind it for minutes,
/// longer than a client holds a call.
pub(super) const QUEUED_BEHIND_JOBS: &[&str] = &[];

pub(super) async fn graphics_card_free() -> Result<(), String> {
    let jobs = fetch("/jobs").await.map_err(|why| format!("The studio's jobs cannot be read: {why}"))?;
    let working: Vec<String> = job_rows(&jobs)?.iter().filter(|job| !finished(job)).map(describe_job).collect();
    if working.is_empty() {
        return Ok(());
    }
    Err(format!("The graphics card is busy: {}. Call studio_wait until idle, then this tool again.", working.join("; ")))
}
