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
    workspace.join(".voice-prompt.wav")
}

/// GET /voice/status — microphone devices, active recording state, and local ASR install status.
pub(super) async fn status(State(st): State<AppState>) -> Json<serde_json::Value> {
    let models_root = st.models_root.clone();
    let snap = tokio::task::spawn_blocking(move || voice_input::status(&models_root))
        .await
        .unwrap_or_else(|_| voice_input::VoiceStatus {
            devices: Vec::new(),
            recording: false,
            seconds: 0,
            level: 0.0,
            asr_installed: false,
            asr_model: None,
            shared_from: None,
            download_bytes: 0,
            installing: false,
            install_pct: 0,
            install_error: None,
        });
    Json(serde_json::to_value(snap).unwrap_or_else(|_| json!({})))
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
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "code": "voice_join", "detail": e.to_string() }))).into_response(),
    }
}

/// POST /voice/stop — stops recording, checks for silence, and transcribes locally with Parakeet v3.
pub(super) async fn stop(State(st): State<AppState>) -> Response {
    let models_root = st.models_root.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<(String, f64), (StatusCode, &'static str, String)> {
        let (path, seconds) = voice_input::stop().map_err(|e| (StatusCode::BAD_REQUEST, "not_recording", e))?;
        let peak = voice_input::wav_peak(&path).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, "voice_read_failed", e))?;
        if peak < voice_input::SILENT_PEAK {
            let _ = std::fs::remove_file(&path);
            return Err((StatusCode::BAD_REQUEST, "record_silent", "No speech detected in the recording.".into()));
        }
        let text = voice_input::transcribe_wav(&models_root, &path);
        let _ = std::fs::remove_file(&path);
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
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "code": "voice_join", "detail": e.to_string() }))).into_response(),
    }
}

/// POST /voice/cancel — cancels an active recording and removes the temporary WAV file.
pub(super) async fn cancel() -> Json<serde_json::Value> {
    let _ = tokio::task::spawn_blocking(voice_input::cancel).await;
    Json(json!({ "recording": false }))
}

/// POST /voice/install — downloads `transcribe-engine-cpu` and `parakeet-v3` into the shared models directory.
pub(super) async fn install(State(st): State<AppState>) -> Response {
    let models_root = st.models_root.clone();
    match voice_input::start_install(models_root) {
        Ok(started) => Json(json!({ "installing": started })).into_response(),
        Err(detail) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "code": "voice_install_failed", "detail": detail }))).into_response(),
    }
}
