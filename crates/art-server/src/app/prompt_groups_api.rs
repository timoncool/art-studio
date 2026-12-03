//! Exact prompt groups among works that match the Library filters.

use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use axum::Json;

use super::create_api::{bad_works_parameter, lost, works_query};
use super::fail::Fail;
use super::http::joined;
use crate::{library, AppState};

fn group_cursor(asked: &[(String, String)]) -> Result<Option<library::PromptGroup>, Fail> {
    let single = |key: &str| {
        let mut values = asked.iter().filter(|(name, _)| name == key).map(|(_, value)| value.as_str());
        let value = values.next();
        if values.next().is_some() {
            return Err(bad_works_parameter(key, "one value"));
        }
        Ok(value)
    };
    match (single("after_count")?, single("after_prompt")?) {
        (None, None) => Ok(None),
        (Some(count), Some(prompt)) => {
            let count = count.parse::<i64>().ok().filter(|&parsed| parsed > 0)
                .filter(|_| count.bytes().all(|byte| byte.is_ascii_digit()))
                .ok_or_else(|| bad_works_parameter("after_count", "a positive decimal integer"))?;
            if prompt.trim().is_empty() {
                return Err(bad_works_parameter("after_prompt", "an exact nonblank prompt"));
            }
            Ok(Some(library::PromptGroup { count, prompt: prompt.to_owned() }))
        }
        (None, Some(_)) => Err(bad_works_parameter("after_count", "required with after_prompt")),
        (Some(_), None) => Err(bad_works_parameter("after_prompt", "required with after_count")),
    }
}

pub(super) async fn works_prompts_list(
    State(state): State<AppState>,
    Query(asked): Query<Vec<(String, String)>>,
) -> Response {
    let (query, _) = match works_query(&asked) {
        Ok(query) => query,
        Err(fail) => return fail.into_response(),
    };
    let after = match group_cursor(&asked) {
        Ok(after) => after,
        Err(fail) => return fail.into_response(),
    };
    let library = state.library.clone();
    match joined(tokio::task::spawn_blocking(move || library.prompt_groups(&query, after.as_ref())).await) {
        Ok(Ok(page)) => Json(page).into_response(),
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use axum::routing::get;
    use axum::Router;
    use serde_json::{json, Value};
    use tower::ServiceExt;

    fn router(state: AppState) -> Router {
        Router::new().route("/works/prompts", get(works_prompts_list)).with_state(state)
    }

    async fn response(app: &Router, uri: &str) -> (StatusCode, Value) {
        let request = Request::builder().uri(uri).body(Body::empty()).unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap())
    }

    #[tokio::test]
    async fn prompt_groups_filter_works_before_counting_and_keep_exact_prompts() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let add = |prompt, seed, project: Option<&str>, purpose: Option<&str>, width| {
            let mut new = library::tests::new_work(prompt, seed);
            new.project = project.map(str::to_owned);
            new.purpose = purpose.map(str::to_owned);
            new.image = art_engine_api::Pixels::filled(width, 8, 3, 0);
            state.library.add(new).unwrap()
        };
        add("prompt", 4, Some("p1"), None, 16);
        add("prompt", 4, Some("p1"), None, 16);
        let upper = add("Prompt", 4, Some("p1"), None, 16);
        add("prompt ", 4, Some("p1"), None, 16);
        add("prompt", 5, Some("p1"), None, 16);
        add("prompt", 4, Some("p1"), None, 8);
        add("other", 4, Some("p1"), None, 16);
        add("prompt", 4, Some("p2"), None, 16);
        add("prompt", 4, Some("p1"), Some("style_preview"), 16);
        add("", 4, Some("p1"), None, 16);
        add(" \t\n\u{00A0}\u{3000}", 4, Some("p1"), None, 16);

        let app = router(state);
        let filter = "/works/prompts?project=p1&seed=4&size=2%3A1&syntax=expression&q=prompt&before=1";
        let (status, first) = response(&app, &format!("{filter}&limit=1")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(first, json!({
            "prompts": [{"prompt":"prompt","count":2}],
            "next": {"prompt":"prompt","count":2}
        }));
        let (_, second) = response(&app, &format!("{filter}&limit=1&after_count=2&after_prompt=prompt")).await;
        assert_eq!(second, json!({
            "prompts": [{"prompt":"Prompt","count":1}],
            "next": {"prompt":"Prompt","count":1}
        }));
        let (_, last) = response(&app, &format!("{filter}&limit=1&after_count=1&after_prompt=Prompt")).await;
        assert_eq!(last, json!({"prompts":[{"prompt":"prompt ","count":1}]}));
        let (_, empty) = response(&app, &format!("{filter}&after_count=1&after_prompt=prompt%20")).await;
        assert_eq!(empty, json!({"prompts":[]}));
        let (_, all_purposes) = response(&app, &format!("{filter}&purpose=all")).await;
        assert_eq!(all_purposes["prompts"][0]["count"], 3);

        let (_, dated_out) = response(&app, &format!("{filter}&since={}", upper.created_at + 301)).await;
        assert_eq!(dated_out, json!({"prompts":[]}));
        let (_, without_fts) = response(&app, "/works/prompts?project=p1&seed=4&size=2%3A1").await;
        assert_eq!(without_fts["prompts"].as_array().unwrap().len(), 4);
        assert_eq!(without_fts["prompts"][1], json!({"prompt":"Prompt","count":1}));
    }

    #[tokio::test]
    async fn prompt_group_cursor_refuses_missing_duplicated_and_malformed_parts() {
        let root = tempfile::tempdir().unwrap();
        let app = router(AppState::new(root.path()));
        for cursor in [
            "after_count=1",
            "after_prompt=cat",
            "after_count=0&after_prompt=cat",
            "after_count=%2B1&after_prompt=cat",
            "after_count=9223372036854775808&after_prompt=cat",
            "after_count=1&after_count=2&after_prompt=cat",
            "after_count=1&after_prompt=cat&after_prompt=dog",
            "after_count=1&after_prompt=%20%C2%A0",
        ] {
            let (status, body) = response(&app, &format!("/works/prompts?{cursor}")).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{cursor}: {body}");
            assert_eq!(body["error"], "bad_request");
        }
        let (status, body) = response(&app, "/works/prompts?syntax=expression&q=cat%7C").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["error"], "works_expression_invalid");
    }
}
