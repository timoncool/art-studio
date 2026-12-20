//! Read-only preflight. A displayed estimate is not a permission, reservation or queue entry.
use art_engine_api::{Operation, Request};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};

use super::{create_api, http::{joined, refuse}};
use crate::{create, AppState};

const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

struct Item {
    model: String,
    stage: &'static str,
    amount: u64,
    seed: u64,
    prompt: bool,
    negative: bool,
    source: bool,
    mask: bool,
    references: usize,
}

fn item(request: &Request, price: impl FnOnce(&Request) -> Option<u64>) -> Option<Item> {
    request.family.strip_prefix("cloud:openrouter:").filter(|id| !id.is_empty())?;
    let stage = match request.operation {
        Operation::Create => "create",
        Operation::Edit | Operation::Refine | Operation::Fill => "edit",
        Operation::Upscale => "upscale",
    };
    Some(Item {
        model: request.family.clone(),
        stage,
        amount: price(request)?,
        seed: request.seed,
        prompt: !request.prompt.is_empty(),
        negative: request.negative.as_deref().is_some_and(|s| !s.is_empty()),
        source: request.source.is_some(),
        mask: request.mask.is_some(),
        references: request.references.len(),
    })
}

fn summary(items: &[Item]) -> Option<Value> {
    let first = items.first()?;
    let mut total = 0u64;
    for entry in items {
        if entry.model != first.model || entry.stage != first.stage || entry.seed > MAX_SAFE_INTEGER {
            return None;
        }
        total = total.checked_add(entry.amount)?;
    }
    if total > MAX_SAFE_INTEGER {
        return None;
    }
    // Ephemeral display correlation only. Never stored in the approval book.
    Some(json!({
        "quote_id": uuid::Uuid::new_v4().to_string(),
        "can_submit": false,
        "expires_in_s": 300,
        "amount_microusd": total,
        "count": items.len(),
        "seed": first.seed,
        "provider": "openrouter",
        "model": first.model,
        "stage": first.stage,
        "sent": {
            "prompt": items.iter().any(|i| i.prompt),
            "negative": items.iter().any(|i| i.negative),
            "source": items.iter().any(|i| i.source),
            "mask": items.iter().any(|i| i.mask),
            "references": items.iter().map(|i| i.references).max().unwrap_or(0),
        },
    }))
}

pub(super) async fn quote(State(state): State<AppState>, Json(mut body): Json<Value>) -> Response {
    let project = match create_api::lift_project(&mut body) {
        Ok(project) => project,
        Err(fail) => return fail.into_response(),
    };
    if let Err(fail) = create_api::lift_first(&mut body) {
        return fail.into_response();
    }
    if body.get("kind").is_some() {
        return refuse(StatusCode::BAD_REQUEST, "bad_recipe", "Expected an image recipe");
    }
    let recipe = match create_api::recipe_of(body) {
        Ok(recipe) => recipe,
        Err(fail) => return fail.into_response(),
    };
    let result = tokio::task::spawn_blocking(move || {
        if let Some(pid) = project {
            state.check_project(&pid).map_err(create::CreateError::Project)?;
        }
        // One snapshot for the entire series, even if a catalog refresh completes meanwhile.
        let Ok(Some(catalog)) = crate::engines::read_cloud_catalog(&state.repo_root) else {
            return Ok(None);
        };
        let items = create::preview_cloud_inputs(&create_api::deps(&state), recipe, |request| {
            item(request, |r| catalog.prepare_quote(r).ok().map(|q| q.amount_microusd))
        })?;
        Ok::<_, create::CreateError>(items.as_deref().and_then(summary))
    }).await;
    match joined(result) {
        Ok(Ok(Some(value))) => Json(value).into_response(),
        Ok(Ok(None)) => refuse(StatusCode::CONFLICT, "cloud_price_unknown", "No exact local price for the entire request"),
        Ok(Err(error)) => create_api::refused(&error),
        Err(response) => response,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock(seed: u64) -> Request {
        Request::new("cloud:openrouter:fixture/paint", Operation::Create, "private prompt", 1024, 1024, 8, seed)
    }

    #[test]
    fn exact_prices_sum_without_exposing_text_or_granting_consent() {
        let mut second = mock(43);
        second.negative = Some("private negative".into());
        let items = [mock(42), second].iter()
            .map(|r| item(r, |request| Some(request.seed + 1))).collect::<Option<Vec<_>>>().unwrap();
        let answer = summary(&items).unwrap();
        assert_eq!(answer["amount_microusd"], 87);
        assert_eq!(answer["count"], 2);
        assert_eq!(answer["seed"], 42);
        assert_eq!(answer["sent"]["negative"], true);
        assert_eq!(answer["can_submit"], false);
        assert!(!answer.to_string().contains("private"));
    }

    #[test]
    fn no_partial_or_rounded_quote() {
        let items = [mock(42), mock(43)].iter()
            .map(|r| item(r, |request| (request.seed == 42).then_some(90))).collect::<Option<Vec<_>>>();
        assert!(items.is_none());
        assert!(summary(&[]).is_none());
        for high in [MAX_SAFE_INTEGER, u64::MAX] {
            assert!(summary(&[item(&mock(1), |_| Some(high)).unwrap(), item(&mock(2), |_| Some(1)).unwrap()]).is_none());
        }
        let mut local = mock(3);
        local.family = "local".into();
        assert!(item(&local, |_| panic!("not a cloud model")).is_none());
    }
}
