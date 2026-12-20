//! Fetch only an image resolved from a catalogue entry, never an agent-supplied URL.
//! Use no credentials, including on signed CDN redirects.
use super::*;
use crate::catalog::{Media, MediaKind};
use reqwest::Url;

fn allowed(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|host| {
            matches!(
                host,
                "image.civitai.com"
                    | "blobs-b2.civitai.com"
                    | "huggingface.co"
                    | "cdn-lfs.huggingface.co"
                    | "cdn-lfs.hf.co"
                    | "us.aws.cdn.hf.co"
                    | "cdn-lfs-us-1.hf.co"
                    | "cas-bridge.xethub.hf.co"
                    | "cdn-uploads.huggingface.co"
            )
        })
}

async fn fetch(url: Url) -> Option<Vec<u8>> {
    if !allowed(&url) {
        return None;
    }
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() < 4 && allowed(attempt.url()) {
            attempt.follow()
        } else {
            attempt.stop()
        }
    });
    let client = dub_llm::net::async_builder()
        .redirect(policy)
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .ok()?;
    let mut res = client.get(url).send().await.ok()?;
    const MAX: usize = 12 * 1024 * 1024;
    if !res.status().is_success() || res.content_length().is_some_and(|n| n > MAX as u64) {
        return None;
    }
    let mut body = Vec::new();
    while let Some(chunk) = res.chunk().await.ok()? {
        if chunk.len() > MAX - body.len() {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    Some(body)
}

fn thumbnail(bytes: Vec<u8>) -> Option<Vec<u8>> {
    let mut image = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(128 * 1024 * 1024);
    image.limits(limits);
    let decoded = image.decode().ok()?;
    let scaled = decoded.thumbnail(640, 640).to_rgb8();
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 89)
        .encode_image(&scaled)
        .ok()?;
    Some(jpeg)
}

pub(super) async fn preview(state: &AppState, media: &Media) -> Response {
    if crate::netpolicy::offline(&state.models_root) {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    if media.kind != MediaKind::Image {
        return failed(&bad("example", "not a still image"));
    }
    let Ok(url) = Url::parse(media.preview_url.as_ref().unwrap_or(&media.url)) else {
        return failed(&bad("example", "missing image address"));
    };
    let Some(bytes) = fetch(url).await else {
        return failed(&bad("example", "preview unavailable"));
    };
    match tokio::task::spawn_blocking(move || thumbnail(bytes)).await {
        Ok(Some(jpeg)) => (
            [
                (header::CONTENT_TYPE, "image/jpeg"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            jpeg,
        )
            .into_response(),
        _ => failed(&bad("example", "unsupported or oversized image")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalogue_preview_requires_a_known_https_host_on_each_hop() {
        assert!(allowed(&Url::parse("https://us.aws.cdn.hf.co/x").unwrap()));
        assert!(!allowed(&Url::parse("https://us.aws.cdn.hf.co.example.org/x").unwrap()));
        assert!(allowed(&Url::parse("https://blobs-b2.civitai.com/x").unwrap()));
        assert!(!allowed(&Url::parse("https://blobs-b2.civitai.com.invalid/x").unwrap()));
        assert!(allowed(&Url::parse("https://image.civitai.com/x").unwrap()));
        for url in [
            "http://huggingface.co/x",
            "https://127.0.0.1/x",
            "https://huggingface.co.invalid/x",
            "https://image.civitai.com:8833/x",
            "https://user@huggingface.co/x",
        ] {
            assert!(!allowed(&Url::parse(url).unwrap()));
        }
        assert!(thumbnail(b"<html>".to_vec()).is_none());
        let mut input = std::io::Cursor::new(Vec::new());
        image::RgbImage::new(1280, 512)
            .write_to(&mut input, image::ImageFormat::Png)
            .unwrap();
        let output = thumbnail(input.into_inner()).unwrap();
        assert_eq!(image::load_from_memory(&output).unwrap().width(), 640);
    }
}
