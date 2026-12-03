use axum::{http::StatusCode, Json};
use serde::Serialize;

use crate::text_mask::installed_families;

#[derive(Serialize)]
pub(super) struct TextFontFamilies {
    families: Vec<String>,
}

pub(super) async fn list() -> Result<Json<TextFontFamilies>, StatusCode> {
    // The first rasterizer lookup may load the system fonts from disk.
    let families = tokio::task::spawn_blocking(installed_families)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(TextFontFamilies { families }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn text_fonts_reply_contains_only_bundled_family_names() {
        let Json(families) = list().await.unwrap();
        assert_eq!(
            serde_json::to_value(families).unwrap(),
            json!({ "families": ["Onest"] })
        );
    }
}
