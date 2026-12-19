use crate::app::AppState;
use crate::voice_input;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;
use std::path::{Path, PathBuf};

fn voice_wav_path(workspace: &Path) -> PathBuf {
    workspace.join(format!(".voice-prompt-{}.wav", uuid::Uuid::new_v4()))
}

fn discard_recording(path: &Path) {
    if let Err(error) = std::fs::remove_file(path) {
        tracing::warn!(%error, "temporary voice recording cleanup failed");
    }
}

fn internal_error(e: impl std::fmt::Display) -> Response {
    (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "code": "voice_join", "detail": e.to_string() }))).into_response()
}

/// GET /voice/status — microphone devices, active recording state, the selected TinyASR pack and install status.
pub(super) async fn status(State(st): State<AppState>) -> Response {
    let models_root = st.models_root.clone();
    match tokio::task::spawn_blocking(move || voice_input::status(&models_root)).await {
        Ok(snap) => Json(serde_json::to_value(snap).unwrap_or_else(|e| json!({ "error": "voice_status_serialize", "detail": e.to_string() }))).into_response(),
        Err(e) => internal_error(e),
    }
}

#[derive(Deserialize, Default)]
pub(super) struct StartBody {
    #[serde(default)]
    device: Option<String>,
}

/// POST /voice/start — starts native microphone recording for a voice prompt.
pub(super) async fn start(State(st): State<AppState>, body: Option<Json<StartBody>>) -> Response {
    let device = body.and_then(|Json(b)| b.device).filter(|d| !d.trim().is_empty());
    let path = voice_wav_path(&st.workspace);
    match tokio::task::spawn_blocking(move || voice_input::start(&path, device)).await {
        Ok(Ok(())) => Json(json!({ "recording": true })).into_response(),
        Ok(Err(detail)) => (StatusCode::CONFLICT, Json(json!({ "code": "voice_start_failed", "detail": detail }))).into_response(),
        Err(e) => internal_error(e),
    }
}

/// POST /voice/stop — stops recording, checks for silence, and transcribes locally with the selected TinyASR pack.
pub(super) async fn stop(State(st): State<AppState>) -> Response {
    let models_root = st.models_root.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<(String, f64), (StatusCode, &'static str, String)> {
        let (path, seconds) = voice_input::stop().map_err(|e| (StatusCode::BAD_REQUEST, "not_recording", e))?;
        let peak = voice_input::wav_peak(&path).map_err(|e| {
            discard_recording(&path);
            (StatusCode::INTERNAL_SERVER_ERROR, "voice_read_failed", e)
        })?;
        if peak < voice_input::SILENT_PEAK {
            discard_recording(&path);
            return Err((StatusCode::BAD_REQUEST, "record_silent", "No speech detected in the recording.".into()));
        }
        let text = voice_input::transcribe_wav(&models_root, &path);
        discard_recording(&path);
        match text {
            Ok(t) => Ok((t, seconds)),
            Err(e) if e == "asr_not_installed" => Err((StatusCode::CONFLICT, "asr_not_installed", "Local speech recognition model is not installed yet.".into())),
            Err(e) => Err((StatusCode::INTERNAL_SERVER_ERROR, "voice_transcribe_failed", e)),
        }
    })
    .await;
    match result {
        Ok(Ok((text, seconds))) => Json(json!({ "text": text, "seconds": seconds })).into_response(),
        Ok(Err((code_status, code, detail))) => (code_status, Json(json!({ "code": code, "detail": detail }))).into_response(),
        Err(e) => internal_error(e),
    }
}

/// POST /voice/cancel — cancels an active recording and removes the temporary WAV file.
pub(super) async fn cancel() -> Response {
    match tokio::task::spawn_blocking(voice_input::cancel).await {
        Ok(Ok(())) => Json(json!({ "recording": false })).into_response(),
        Ok(Err(error)) => internal_error(error),
        Err(error) => internal_error(error),
    }
}

#[derive(Deserialize, Default)]
pub(super) struct InstallBody {
    #[serde(default)]
    pack: Option<String>,
}

/// POST /voice/install — downloads the selected (or named) TinyASR pack and Silero VAD into `models/voice`.
pub(super) async fn install(State(st): State<AppState>, body: Option<Json<InstallBody>>) -> Response {
    let models_root = st.models_root.clone();
    let pack = body.and_then(|Json(b)| b.pack).map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
    let result = tokio::task::spawn_blocking(move || voice_input::start_install(&models_root, pack)).await;
    match result {
        Ok(Ok(started)) => Json(json!({ "installing": started })).into_response(),
        Ok(Err(code)) => install_error(&code),
        Err(e) => internal_error(e),
    }
}

fn install_error(code: &str) -> Response {
    match code {
        "offline" => (StatusCode::CONFLICT, Json(json!({ "code": "offline", "detail": t!("network-offline") }))).into_response(),
        "disk_space" => (StatusCode::CONFLICT, Json(json!({ "code": "disk_space", "detail": "Not enough free disk space for the voice pack." }))).into_response(),
        "voice_download_busy" => (StatusCode::CONFLICT, Json(json!({ "code": "voice_download_busy", "detail": "Another voice pack download is running." }))).into_response(),
        "unknown_pack" => (StatusCode::BAD_REQUEST, Json(json!({ "code": "unknown_pack", "detail": "Unknown voice pack." }))).into_response(),
        other => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "code": "voice_install_failed", "detail": other }))).into_response(),
    }
}

/// POST /voice/pause — pauses the running voice pack download; install again with the same pack to resume.
pub(super) async fn pause() -> Response {
    match tokio::task::spawn_blocking(voice_input::pause_install).await {
        Ok(paused) => Json(json!({ "paused": paused })).into_response(),
        Err(e) => internal_error(e),
    }
}

#[derive(Deserialize)]
pub(super) struct PackBody {
    pack: String,
}

/// POST /voice/select — saves the chosen voice pack in `models/active.json` (`voice_pack`).
pub(super) async fn select(State(st): State<AppState>, Json(body): Json<PackBody>) -> Response {
    let models_root = st.models_root.clone();
    let pack = body.pack.trim().to_string();
    let saved = pack.clone();
    match tokio::task::spawn_blocking(move || voice_input::set_selected_pack(&models_root, &pack)).await {
        Ok(Ok(())) => Json(json!({ "selected": saved })).into_response(),
        Ok(Err(code)) => install_error(&code),
        Err(e) => internal_error(e),
    }
}

/// POST /voice/remove — moves an installed pack (and VAD when no pack is left) to the recycle bin.
pub(super) async fn remove(State(st): State<AppState>, Json(body): Json<PackBody>) -> Response {
    let models_root = st.models_root.clone();
    let pack = body.pack.trim().to_string();
    match tokio::task::spawn_blocking(move || voice_input::remove_pack(&models_root, &pack)).await {
        Ok(Ok(removed)) => Json(json!({ "removed": removed })).into_response(),
        Ok(Err(code)) => install_error(&code),
        Err(e) => internal_error(e),
    }
}


#[test]
fn a_new_recording_cannot_overwrite_the_clip_being_transcribed() {
    let root = Path::new("workspace");
    let first = voice_wav_path(root);
    assert_eq!(first.parent(), Some(root));
    assert_ne!(first, voice_wav_path(root));
}
