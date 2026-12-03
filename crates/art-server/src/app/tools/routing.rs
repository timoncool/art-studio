//! In-process REST calls for application tools.

use super::*;

// ---------------------------------------------------------------- calling a route

/// The router the tools call.
pub(super) fn studio_api() -> Result<Router, String> {
    API.try_with(Router::clone).map_err(|_| "the current request has no studio API".to_string())
}

/// A route's answer as it came.
pub(super) struct Reply {
    pub(super) status: StatusCode,
    pub(super) mime: String,
    pub(super) bytes: axum::body::Bytes,
}

/// Builds the route's request and calls it inside the process. A page instead of an answer means the route is not
/// there.
pub(super) async fn respond(call: Call) -> Result<Response, String> {
    let api = studio_api()?;
    let asked = format!("{} {}", call.method, call.path);
    let mut builder = Request::builder()
        .method(call.method)
        .uri(&call.path)
        .header(header::HOST, "127.0.0.1")
        .header(window::AGENT_HEADER, "1");
    // the OpenAI-compatible routes ask other programs for the key; a tool is the studio itself
    if call.path.starts_with("/v1/") {
        if let Some((token, _)) = crate::platform::credentials::api_token() {
            builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
    }
    let request = match call.payload {
        Payload::None | Payload::Stream { body: None, .. } => builder.body(Body::empty()),
        Payload::Window { command, .. } => return Err(format!("{command} is a command of the studio's window, not a route")),
        Payload::Json(body) | Payload::Stream { body: Some(body), .. } => builder.header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())),
    }
    .map_err(|error| error.to_string())?;
    let response = match api.oneshot(request).await {
        Ok(response) => response,
        Err(never) => match never {},
    };
    if mime_of(&response).starts_with("text/html") {
        return Err(format!("The studio has no route {asked}: its page answered instead."));
    }
    Ok(response)
}

pub(super) fn mime_of(response: &Response) -> String {
    response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string()
}

/// A route's whole answer.
pub(super) async fn reply_of(response: Response) -> Result<Reply, String> {
    let status = response.status();
    let mime = mime_of(&response);
    let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024 * 1024)
        .await
        .map_err(|error| error.to_string())?;
    Ok(Reply { status, mime, bytes })
}

/// Calls a route inside the process and returns what it answered.
pub(super) async fn call_route_raw(call: Call) -> Result<Reply, String> {
    reply_of(respond(call).await?).await
}

/// A route's answer as text, cut to a size an agent reads.
pub(super) fn reply_text(reply: &Reply) -> String {
    let mut text = match serde_json::from_slice::<Value>(&reply.bytes) {
        Ok(value) => serde_json::to_string(&value).unwrap_or_default(),
        Err(_) => String::from_utf8_lossy(&reply.bytes).into_owned(),
    };
    if text.trim().is_empty() {
        text = if reply.status.is_success() {
            "Done.".into()
        } else {
            reply.status.to_string()
        };
    }
    text
}

/// Calls a route inside the process and returns what it answered.
pub(super) async fn call_route(call: Call) -> Result<(StatusCode, String), String> {
    let reply = call_route_raw(call).await?;
    Ok((reply.status, reply_text(&reply)))
}

