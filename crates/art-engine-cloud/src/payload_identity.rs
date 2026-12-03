use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use crate::Provider;

/// Hash an already validated provider payload with its provider and provider model ID.
/// The model ID is explicit because some providers use it only in the URL.
pub fn provider_payload_digest(
    provider: Provider,
    model_id: &str,
    mut payload: Map<String, Value>,
) -> serde_json::Result<[u8; 32]> {
    if provider == Provider::Runware {
        payload.remove("taskUUID");
    }
    let mut payload = Value::Object(payload);
    payload.sort_all_objects();
    let encoded = serde_json::to_vec(&(
        "art-studio/cloud-provider-payload/v1",
        provider.as_str(),
        model_id,
        payload,
    ))?;
    Ok(Sha256::digest(encoded).into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn digest(provider: Provider, model: &str, payload: &Value) -> [u8; 32] {
        provider_payload_digest(provider, model, payload.as_object().unwrap().clone()).unwrap()
    }

    #[test]
    fn canonicalizes_nested_object_keys_but_preserves_array_order() {
        let first = json!({"seed": 7, "inputs": [{"width": 8, "image": "a"}, {"image": "b"}]});
        let reordered = json!({"inputs": [{"image": "a", "width": 8}, {"image": "b"}], "seed": 7});
        let original = digest(Provider::Fal, "model-a", &first);
        assert_eq!(original, digest(Provider::Fal, "model-a", &reordered));
        let mut swapped = first.clone();
        swapped["inputs"].as_array_mut().unwrap().swap(0, 1);
        assert_ne!(original, digest(Provider::Fal, "model-a", &swapped));
    }

    #[test]
    fn binds_provider_model_seed_and_image_data() {
        let payload = json!({"seed": 7, "image": "data:image/png;base64,YQ=="});
        let original = digest(Provider::Fal, "model-a", &payload);
        assert_ne!(original, digest(Provider::Openrouter, "model-a", &payload));
        assert_ne!(original, digest(Provider::Fal, "model-b", &payload));
        let mut changed_seed = payload.clone();
        changed_seed["seed"] = json!(8);
        assert_ne!(original, digest(Provider::Fal, "model-a", &changed_seed));
        let mut changed_image = payload;
        changed_image["image"] = json!("data:image/png;base64,Yg==");
        assert_ne!(original, digest(Provider::Fal, "model-a", &changed_image));
    }

    #[test]
    fn ignores_only_runwares_top_level_task_uuid() {
        let first = json!({
            "taskUUID": "00000000-0000-4000-8000-000000000001",
            "inputs": {"taskUUID": "nested-a"}
        });
        let mut second = first.clone();
        second["taskUUID"] = json!("00000000-0000-4000-8000-000000000002");
        let original = digest(Provider::Runware, "model-a", &first);
        assert_eq!(original, digest(Provider::Runware, "model-a", &second));
        assert_ne!(
            digest(Provider::Fal, "model-a", &first),
            digest(Provider::Fal, "model-a", &second)
        );
        second["inputs"]["taskUUID"] = json!("nested-b");
        assert_ne!(original, digest(Provider::Runware, "model-a", &second));
    }
}
