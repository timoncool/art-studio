//! Component preparation, readiness policy and activation before engine execution.

use std::path::Path;

use serde::Serialize;
use serde_json::{json, Value};

use crate::engines::selection;
use crate::setup::{component_status, free_bytes, manifest, Component, ComponentStatus, Delivery, DlError, ProgressCb, Requirement};
use crate::{jobs, setup};

// ── Полный статус (для GET /setup/status) ────────────────────────────────────

/// A component this release updates, with why.
#[derive(Clone, Debug, Serialize)]
pub struct ComponentUpdate {
    pub id: String,
    pub name: String,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupStatus {
    pub components: Vec<ComponentStatus>,
    /// The required components this release replaces on a computer that has their earlier version, each with the
    /// reason: with them and nothing else missing, the window shows an update, not a first start.
    pub updates: Vec<ComponentUpdate>,
    /// Всё ли обязательное на месте (тогда фронт показывает обычный hero, а не «первый запуск»).
    pub ready: bool,
    /// Совокупный размер того, что ещё надо скачать (обязательное+рекомендованное, что missing и Download).
    pub download_pending: u64,
    /// Драйвер NVIDIA найден (nvcuda.dll грузится); годится ли он под CUDA 13 — в gpu.
    pub driver_ok: bool,
    /// Папка моделей (куда кладёт «Первый запуск»).
    pub models_dir: String,
    /// Свободно на томе моделей, байт; None — ОС не ответила, место не проверяется.
    pub free_bytes: Option<u64>,
    /// Видеокарта и драйвер против требований CUDA 13.
    pub gpu: crate::engines::hw::GpuReport,
    /// Фоновая закачка (идёт, на паузе, прервана перезапуском, упала или завершилась). Заполняет обработчик.
    pub active: Option<super::downloads::DownloadJob>,
}

/// Video memory kept free for the desktop and windows on top of a model's estimate.
const VRAM_HEADROOM: u64 = 512 * 1024 * 1024;

/// Marks each model by whether it fits the card's video memory (`total`, bytes; 0 is unknown); in a group of
/// quantizations of one model (`alpha`, `alpha-q6_k`, ...) the largest fitting variant becomes required.
/// A group where nothing fits does not hold readiness back: that stage runs on a server or in the cloud. A group
/// with a downloaded variant is left alone: the choice is made.
fn fit_to_vram(comps: &mut [ComponentStatus], total: u64) {
    if total == 0 {
        return;
    }
    let group = setup::model_group;
    for c in comps.iter_mut().filter(|c| c.vram > 0) {
        c.fits_vram = Some(c.vram + VRAM_HEADROOM <= total);
    }
    let groups: std::collections::BTreeSet<String> = comps
        .iter()
        .filter(|c| c.vram > 0 && c.requirement == Requirement::Required && c.fits_vram == Some(false))
        .map(|c| group(&c.id))
        .filter(|g| !comps.iter().any(|c| c.vram > 0 && c.installed && group(&c.id) == *g))
        .collect();
    for g in groups {
        let best = comps
            .iter()
            .filter(|c| c.vram > 0 && group(&c.id) == g && c.fits_vram == Some(true))
            .max_by_key(|c| c.vram)
            .map(|c| c.id.clone());
        for c in comps.iter_mut().filter(|c| c.vram > 0 && group(&c.id) == g) {
            if Some(&c.id) == best.as_ref() {
                c.requirement = Requirement::Required;
            } else if c.requirement == Requirement::Required {
                c.requirement = Requirement::Optional;
            }
        }
    }
}

/// Variants of one model (`gamma`, `gamma-ultra`, ...) are interchangeable: a downloaded variant covers the group and
/// the required default no longer holds readiness back, so the first run never waits for a variant nobody chose.
fn installed_variant_covers_group(comps: &mut [ComponentStatus]) {
    let group = setup::model_group;
    let covered: std::collections::BTreeSet<String> = comps.iter().filter(|c| c.vram > 0 && c.installed).map(|c| group(&c.id)).collect();
    for c in comps.iter_mut() {
        if c.vram > 0 && !c.installed && c.requirement == Requirement::Required && covered.contains(&group(&c.id)) {
            c.requirement = Requirement::Optional;
        }
    }
}

/// Whether the setup screen judges the models against the card: the CUDA or Vulkan build is chosen, or nothing is
/// chosen and an engine build computes on a card this computer has (integrated graphics under the Vulkan build
/// reads as `cpu` to `local_backend` when no CUDA build is present). A person who chose the processor gets no fit.
fn judges_fit(backend: &str, chosen_cpu: bool, card: u64) -> bool {
    backend != "cpu" || (card > 0 && !chosen_cpu)
}

pub fn setup_status(repo_root: &Path) -> SetupStatus {
    setup_status_gated(repo_root, &[])
}

/// The status with the components of `gate` (the least a first run needs, `first_run::gate`) made required.
pub fn setup_status_gated(repo_root: &Path, gate: &[String]) -> SetupStatus {
    let mut comps: Vec<ComponentStatus> = manifest().iter().map(|c| component_status(repo_root, c)).collect();
    for c in comps.iter_mut().filter(|c| gate.contains(&c.id)) {
        c.requirement = Requirement::Required;
    }
    let mroot = crate::app::models_root(repo_root);
    let card = crate::engines::card_for_fit(repo_root);
    let chosen_cpu = selection::load_selection(&mroot).get("local_backend").and_then(Value::as_str).map(str::trim) == Some("cpu");
    if judges_fit(selection::local_backend(&mroot), chosen_cpu, card) {
        fit_to_vram(&mut comps, card);
    }
    installed_variant_covers_group(&mut comps);
    // ready = всё СКАЧИВАЕМОЕ/бандл-обязательное на месте. External (драйвер NVIDIA) НЕ гейтит: без NVIDIA
    // приложение работает на CPU/в облаке, а старый драйвер — предупреждение на экране, а не запертый вход.
    let ready = comps
        .iter()
        .filter(|c| c.requirement == Requirement::Required && c.delivery != Delivery::External)
        .all(|c| c.installed);
    let download_pending = comps
        .iter()
        // a quantization nobody chose is not owed: the catalogue lists every one of every model
        .filter(|c| c.delivery == Delivery::Download && !c.installed && c.requirement != Requirement::Optional)
        .map(|c| c.size.saturating_sub(c.bytes_on_disk))
        .sum();
    let gpu = crate::engines::hw::gpu_report();
    let updates = comps
        .iter()
        .filter(|c| c.requirement == Requirement::Required && c.delivery == Delivery::Download && !c.installed)
        .filter(|c| manifest().iter().find(|m| m.id == c.id).is_some_and(|m| setup::has_earlier_version(repo_root, m)))
        .map(|c| ComponentUpdate { id: c.id.clone(), name: c.name.clone(), reason: setup::update_reason(&c.id) })
        .collect();
    SetupStatus {
        updates,
        components: comps,
        ready,
        download_pending,
        driver_ok: gpu.nvidia,
        models_dir: mroot.to_string_lossy().to_string(),
        free_bytes: free_bytes(&mroot),
        gpu,
        active: None,
    }
}

pub(crate) fn remove_components(repo_root: &Path, ids: &[String]) -> Result<setup::RemovalReport, DlError> {
    let mroot = crate::app::models_root(repo_root);
    setup::remove_files(repo_root, ids, |id| {
        let mut errors = Vec::new();
        for (engine, variant) in setup::component_selection(id) {
            if let Err(e) = selection::clear_selection_if(&mroot, engine, &variant) {
                errors.push(format!("active.json ({engine}): {e}"));
            }
        }
        errors
    })
}

/// Итог закачки: статус каждого компонента; скачанный вариант модели становится активным (models/active.json),
/// иначе резолв взял бы дефолт и альт-квант бы не применился.
fn finish(repo_root: &Path, selected: &[&Component]) -> Value {
    let mroot = crate::app::models_root(repo_root);
    let mut results = Vec::new();
    for c in selected {
        let st = component_status(repo_root, c);
        if st.installed {
            for (engine, variant) in setup::component_selection(c.id) {
                if let Err(e) = crate::engines::selection::set_selection(&mroot, engine, &variant) {
                    tracing::warn!("active.json: the choice {engine}={variant} was not written: {e}");
                }
            }
        }
        results.push(json!({ "id": c.id, "installed": st.installed, "missing": st.missing }));
    }
    let overall = setup_status(repo_root);
    json!({ "components": results, "ready": overall.ready })
}

/// Скачать набор компонентов по id (идемпотентно: целые файлы закреплённой версии пропускаются, уже лежащий
/// файл перед пропуском сверяется по SHA-256). Тело синхронное: зовут фоновый поток менеджера или джоба.
/// cancel — пауза: скачанное остаётся в .part с манифестом чанков и докачивается следующим запуском.
pub fn download_components(repo_root: &Path, ids: &[String], cancel: &dyn Fn() -> bool, progress: &ProgressCb) -> Result<Value, DlError> {
    let done = setup::fetch_components(repo_root, ids, cancel, progress, |selected| finish(repo_root, selected))?;
    if ids.iter().any(|id| id.starts_with("onnxruntime")) {
        crate::app::point_ort(repo_root);
    }
    Ok(done)
}

/// Downloads the listed components that are not on disk; cancelling the job stops the download.
#[expect(dead_code, reason = "fetches missing components before a job (component fetch stage)")]
pub(crate) fn ensure_components(repo_root: &Path, ids: &[&str], progress: &setup::ProgressCb) -> Result<(), String> {
    ensure_components_with(repo_root, ids, progress, &download_components)
}

#[expect(dead_code, reason = "parameter type of ensure_components_with (component fetch stage)")]
type Download<'a> = dyn Fn(&Path, &[String], &dyn Fn() -> bool, &ProgressCb) -> Result<Value, DlError> + 'a;

#[expect(dead_code, reason = "body of ensure_components (component fetch stage)")]
fn ensure_components_with(repo_root: &Path, ids: &[&str], progress: &ProgressCb, download: &Download<'_>) -> Result<(), String> {
    let manifest = setup::manifest();
    let need: Vec<String> = ids
        .iter()
        .filter(|id| {
            manifest
                .iter()
                .find(|c| c.id == **id)
                .is_some_and(|c| !setup::component_status(repo_root, c).installed)
        })
        .map(|id| id.to_string())
        .collect();
    if need.is_empty() {
        return Ok(());
    }
    progress(json!({ "stage": "download", "msg": t!("setup-fetching-missing") }));
    let ctl = jobs::current();
    let cancel = move || ctl.as_ref().is_some_and(|c| c.is_cancelled());
    download(repo_root, &need, &cancel, progress).map(|_| ()).map_err(|e| e.detail)
}

/// Before a job, the components it needs that are not on disk are downloaded inside the job: its progress goes to
/// the job's own events and cancelling the job stops the download.
#[expect(dead_code, reason = "fetches missing components before a job (component fetch stage)")]
pub(crate) fn ensure_job_components(repo_root: &Path, ids: &[&str], progress: &setup::ProgressCb) -> Result<(), String> {
    ensure_components(repo_root, ids, progress)
}

#[cfg(test)]
mod tests;
