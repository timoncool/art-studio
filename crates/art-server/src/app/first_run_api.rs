//! HTTP adapters of the first run: what this computer is and the least model for it, the run mode, the low-memory
//! choice, the downloads the run starts, how the run is left, and the privacy table with the consents.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::families_api::{install_body, EngineRuns};
use super::http::joined;
use crate::first_run::{self, Machine, PrivacyInputs};
use crate::setup::DlError;
use crate::AppState;

fn refused(error: DlError) -> Response {
    let status = match error.code {
        "bad_request" | "unknown_consent" => StatusCode::BAD_REQUEST,
        "not_installed" | "no_set" | "cannot_run_here" => StatusCode::CONFLICT,
        "first_run_unreadable" => StatusCode::UNPROCESSABLE_ENTITY,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (status, Json(json!({ "error": error.code, "code": error.code, "detail": error.detail }))).into_response()
}

fn machine() -> Machine {
    let gpu = crate::engines::hw::gpu_report();
    let snapshot = crate::engines::hw::snapshot();
    let gpu_name = gpu.name.clone().or_else(|| Some(snapshot.gpu_name.clone()).filter(|name| !name.is_empty())).or_else(crate::engines::hw::display_adapter);
    Machine { gpu_name, vram: crate::engines::hw::card_memory(), ram: snapshot.total_ram }
}

fn report_now(state: &AppState) -> Result<Value, DlError> {
    let kept = first_run::saved(&state.repo_root)?;
    let mode = crate::engines::selection::run_mode(&state.models_root);
    let mut answer = first_run::report(
        crate::families::doc(),
        &machine(),
        &EngineRuns::of(&state.engines),
        &state.repo_root,
        mode,
        &kept,
        crate::setup::free_bytes(&state.models_root),
    );
    let store = crate::families::store();
    let disk = crate::families::Folder::new(&state.repo_root);
    let selection = crate::engines::selection::load_selection(&state.models_root);
    let chosen = |family: &str| crate::models::chosen_quant(&selection, family);
    let overview = crate::families::overview(store.current(), store.refreshes(), crate::engines::hw::card_memory(), &disk, &EngineRuns::of(&state.engines), &chosen);
    answer["sets"] = json!(overview.sets);
    Ok(answer)
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, DlError> + Send + 'static) -> Result<T, Box<Response>> {
    match joined(tokio::task::spawn_blocking(work).await) {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => Err(Box::new(refused(error))),
        Err(response) => Err(Box::new(response)),
    }
}

async fn report(state: AppState) -> Response {
    match blocking(move || report_now(&state)).await {
        Ok(answer) => Json(answer).into_response(),
        Err(response) => *response,
    }
}

/// GET /first-run — this computer as the first run sees it: the card and its memory, the set offered, the
/// least model with its files, engine builds and sizes (`minimum`; when a model that works here is on disk whole,
/// `models_ready` is true, `picture_family` names it and `files` are its files), whether it runs here (`verdict`: ready,
/// slow, cannot) with the reason in words, the exits of a computer that cannot run it, the run mode, the
/// low-memory choice, how the run was left (`passed`, `how`) and the sets with their marks (`sets`).
pub(super) async fn status(State(state): State<AppState>) -> Response {
    report(state).await
}

/// POST /first-run/recheck — looks at the card and the driver again and answers as `GET /first-run`.
pub(super) async fn recheck(State(state): State<AppState>) -> Response {
    crate::engines::hw::probe_again();
    report(state).await
}

fn text_field<'a>(body: &'a Value, name: &str) -> Option<&'a str> {
    body.get(name).and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty())
}

fn wrong(field: &str, detail: &str) -> DlError {
    DlError::new("bad_request", t!("engine-bad-request", field = field.to_string(), detail = detail.to_string()))
}

/// POST /first-run/mode `{mode: local | cloud | mixed}` — where pictures are made. Cloud and mixed leave the
/// first run (`how` is the mode): the window leads on to the keys of the settings.
pub(super) async fn set_mode(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let outcome = blocking(move || {
        let mode = text_field(&body, "mode").filter(|mode| matches!(*mode, "local" | "cloud" | "mixed")).ok_or_else(|| wrong("mode", "local, cloud or mixed"))?;
        crate::engines::selection::set_selection(&state.models_root, "run_mode", mode).map_err(|e| DlError::new("io", e.to_string()))?;
        if mode != "local" {
            first_run::finish(&state.repo_root, mode)?;
        }
        report_now(&state)
    })
    .await;
    match outcome {
        Ok(answer) => Json(answer).into_response(),
        Err(response) => *response,
    }
}

/// POST /first-run/low-memory `{on}` — the first model becomes the smallest quantization.
pub(super) async fn set_low_memory(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let outcome = blocking(move || {
        let on = body.get("on").and_then(Value::as_bool).ok_or_else(|| wrong("on", "true or false"))?;
        first_run::set_low_memory(&state.repo_root, on)?;
        report_now(&state)
    })
    .await;
    match outcome {
        Ok(answer) => Json(answer).into_response(),
        Err(response) => *response,
    }
}

/// A download for a computer whose verdict is "cannot run here" is refused: it would fill the disk with models
/// nothing here can use.
fn refuse_where_it_cannot_run(doc: &crate::families::Doc, vram: u64, runs: &dyn crate::families::Runs, disk: &dyn crate::families::Disk, low_memory: bool) -> Result<(), DlError> {
    if first_run::waits_for_an_exit(doc, vram, runs, disk, "local", low_memory) {
        return Err(DlError::new("cannot_run_here", t!("first-run-cannot-run-here")));
    }
    Ok(())
}

/// POST /first-run/start — downloads the least model with its engine build as one download of the downloader (the
/// answer is that of `/families/install`); the low-memory choice takes the smallest quantization. When a model
/// that works here is on disk whole, that model is installed instead: its engine build and what it lacks. Refused
/// (409) with `cannot_run_here` when this computer cannot run the least model.
pub(super) async fn start(State(state): State<AppState>) -> Response {
    let work = state.clone();
    let body = blocking(move || {
        let kept = first_run::saved(&work.repo_root)?;
        let (doc, vram, runs, disk) = (crate::families::doc(), crate::engines::hw::card_memory(), EngineRuns::of(&work.engines), crate::families::Folder::new(&work.repo_root));
        let target = first_run::install_target(doc, vram, &runs, &disk, kept.low_memory).ok_or_else(|| DlError::new("no_set", t!("first-run-no-set")))?;
        refuse_where_it_cannot_run(doc, vram, &runs, &disk, kept.low_memory)?;
        Ok(target)
    })
    .await;
    match body {
        Ok(body) => install_body(state, body).await,
        Err(response) => *response,
    }
}

/// POST /first-run/recommended-set — downloads everything of the set offered for this card as one download (the
/// answer is that of `/families/install`); refused (409) with `no_set` when no set suits the card and with
/// `cannot_run_here` when this computer cannot run the set's least model.
pub(super) async fn recommended_set(State(state): State<AppState>) -> Response {
    let work = state.clone();
    let body = blocking(move || {
        let (doc, vram, runs) = (crate::families::doc(), crate::engines::hw::card_memory(), EngineRuns::of(&work.engines));
        let set = crate::families::recommended(doc, vram, &runs).ok_or_else(|| DlError::new("no_set", t!("first-run-no-set")))?;
        let low_memory = first_run::saved(&work.repo_root)?.low_memory;
        refuse_where_it_cannot_run(doc, vram, &runs, &crate::families::Folder::new(&work.repo_root), low_memory)?;
        Ok(json!({ "set": set.id }))
    })
    .await;
    match body {
        Ok(body) => install_body(state, body).await,
        Err(response) => *response,
    }
}

/// POST /first-run/finish `{how: installed | look_around | cloud | mixed | own_models}` — the first run is left;
/// the window shows the studio and does not ask again. `installed` is refused (`not_installed`) while the least
/// model or its engine build is still missing on disk.
pub(super) async fn finish(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let outcome = blocking(move || {
        let how = text_field(&body, "how").ok_or_else(|| wrong("how", &first_run::HOW.join(", ")))?;
        if how == "installed" && report_now(&state)?["minimum"]["missing_bytes"].as_u64() != Some(0) {
            return Err(DlError::new("not_installed", t!("first-run-not-installed")));
        }
        first_run::finish(&state.repo_root, how)?;
        report_now(&state)
    })
    .await;
    match outcome {
        Ok(answer) => Json(answer).into_response(),
        Err(response) => *response,
    }
}

fn privacy_now(state: &AppState) -> Result<Value, DlError> {
    let given = first_run::consents(&state.repo_root)?;
    let consents: Vec<Value> = first_run::consent_ids().map(|id| {
        let text = match id {
            "download" => t!("consent-download"),
            first_run::MEMORY_CONSENT => t!("memory-exit-ram"),
            _ => unreachable!("missing label for consent {id}"),
        };
        json!({ "id": id, "given": given.get(id).copied().unwrap_or(false), "text": text })
    }).collect();
    let statistics = super::hub::statistics_on();
    let offline = crate::families::network(&state.models_root).offline;
    let rows = first_run::privacy_table(&PrivacyInputs {
        statistics,
        offline,
        mode: crate::engines::selection::run_mode(&state.models_root),
        cloud_key: crate::platform::credentials::openrouter_source().is_some(),
    });
    let hub = super::hub::network_refusal(offline, statistics).map(|(code, detail)| json!({ "code": code, "detail": detail }));
    Ok(json!({ "rows": rows, "consents": consents, "hub": hub }))
}

/// GET /privacy — what leaves the computer, where to, whether it is on now and how to turn it off (`rows`), and
/// the consents the person gave with "do not ask again" (`consents`), and why the studios' hub cannot be
/// reached now (`hub`: `{code, detail}` with code `offline` or `statistics_off`, null when it can).
pub(super) async fn privacy(State(state): State<AppState>) -> Response {
    match blocking(move || privacy_now(&state)).await {
        Ok(answer) => Json(answer).into_response(),
        Err(response) => *response,
    }
}

/// POST /consents/{id} `{given}` — gives a consent or takes it back; the question it stood for is asked again
/// once it is taken back. Answers as `GET /privacy`.
pub(super) async fn set_consent(State(state): State<AppState>, Path(id): Path<String>, Json(body): Json<Value>) -> Response {
    let outcome = blocking(move || {
        if !first_run::consent_ids().any(|known| known == id.as_str()) {
            return Err(DlError::new("unknown_consent", t!("consent-unknown", id = id.clone())));
        }
        let given = body.get("given").and_then(Value::as_bool).ok_or_else(|| wrong("given", "true or false"))?;
        first_run::update_consents(&state.repo_root, |all| {
            all.insert(id, given);
        })?;
        privacy_now(&state)
    })
    .await;
    match outcome {
        Ok(answer) => Json(answer).into_response(),
        Err(response) => *response,
    }
}

#[cfg(test)]
mod tests;
