//! Exact prompt groups and local template similarity under the Library filters.

use std::time::Instant;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use tokio::sync::Semaphore;

use super::create_api::{bad_works_parameter, lost, works_query};
use super::fail::Fail;
use super::http::{joined, refuse};
use super::prompt_group_pages::Page;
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

const MAX_ANCHOR_BYTES: usize = 4096;
const MAX_FILTER_BYTES: usize = 16 * 1024;
const DEFAULT_MIN_SCORE: u16 = 8000;
const SIMILARITY_ALGORITHM: &str = "unicode-trigram-dice-v1";
static SIMILARITY_SCANS: Semaphore = Semaphore::const_new(2);

struct SimilarRequest<'a> {
    query: library::Query,
    anchor: &'a str,
    min_score: u16,
    cursor: Option<&'a str>,
    key: String,
}

fn similar_query(asked: &[(String, String)]) -> Result<SimilarRequest<'_>, Fail> {
    for key in [
        "prompt_exact",
        "before",
        "after",
        "after_count",
        "after_prompt",
        "facets",
    ] {
        if asked.iter().any(|(name, _)| name == key) {
            return Err(bad_works_parameter(key, "unavailable for similar prompts"));
        }
    }
    let single = |key: &str| {
        let mut values = asked
            .iter()
            .filter(|(name, _)| name == key)
            .map(|(_, value)| value.as_str());
        let value = values.next();
        if values.next().is_some() {
            return Err(bad_works_parameter(key, "one value"));
        }
        Ok(value)
    };
    let anchor = single("anchor")?
        .filter(|value| {
            !value.trim().is_empty() && !value.contains('\0') && value.len() <= MAX_ANCHOR_BYTES
        })
        .ok_or_else(|| {
            bad_works_parameter(
                "anchor",
                "a nonblank prompt without null characters, up to 4096 UTF-8 bytes",
            )
        })?;
    let cursor = single("cursor")?;
    let bytes = asked
        .iter()
        .filter(|(key, _)| key != "cursor")
        .map(|(key, value)| key.len() + value.len() + 2)
        .sum::<usize>();
    if bytes > MAX_FILTER_BYTES {
        return Err(bad_works_parameter("filters", "at most 16 KiB"));
    }

    let decimal = |key, default, min, max, expected| match single(key)? {
        None => Ok(default),
        Some(value) => value
            .parse::<u16>()
            .ok()
            .filter(|_| value.bytes().all(|byte| byte.is_ascii_digit()))
            .filter(|parsed| (min..=max).contains(parsed))
            .ok_or_else(|| bad_works_parameter(key, expected)),
    };
    let limit = decimal("limit", 60, 1, 100, "an integer from 1 to 100")?;
    let min_score = decimal(
        "min_score",
        DEFAULT_MIN_SCORE,
        0,
        library::MAX_PROMPT_SIMILARITY_SCORE,
        "an integer from 0 to 10000",
    )?;
    let (mut query, _) = works_query(asked)?;
    query.limit = u32::from(limit);
    query.model.sort_unstable();
    query.model.dedup();
    query.operation.sort_unstable();
    query.operation.dedup();

    // Cache identity is process-local. Include the complete parsed filter and preserve the
    // anchor exactly; parameter order, URL encoding, defaults and repeated list order do not matter.
    let key = format!("{:?}", (anchor, min_score, &query));
    if key.len() > MAX_FILTER_BYTES {
        return Err(bad_works_parameter(
            "filters",
            "at most 16 KiB after parsing",
        ));
    }
    Ok(SimilarRequest {
        query,
        anchor,
        min_score,
        cursor,
        key,
    })
}

fn similar_response(page: Page) -> Response {
    #[derive(Serialize)]
    struct Answer {
        prompts: Vec<library::SimilarPromptGroup>,
        #[serde(skip_serializing_if = "Option::is_none")]
        next: Option<String>,
        algorithm: &'static str,
    }

    Json(Answer {
        prompts: page.rows,
        next: page.next,
        algorithm: SIMILARITY_ALGORITHM,
    })
    .into_response()
}

pub(super) async fn similar(
    State(state): State<AppState>,
    Query(asked): Query<Vec<(String, String)>>,
) -> Response {
    let request = match similar_query(&asked) {
        Ok(request) => request,
        Err(fail) => return fail.into_response(),
    };
    if let Some(token) = request.cursor {
        return match state
            .prompt_group_pages
            .page(token, &request.key, Instant::now())
        {
            Ok(page) => similar_response(page),
            Err(_) => refuse(
                StatusCode::CONFLICT,
                "prompt_groups_cursor_stale",
                "Start the similar prompt search again.",
            ),
        };
    }
    let Ok(permit) = SIMILARITY_SCANS.try_acquire() else {
        return refuse(
            StatusCode::SERVICE_UNAVAILABLE,
            "prompt_groups_busy",
            "Another similar prompt search is running.",
        );
    };
    let SimilarRequest {
        query,
        anchor,
        min_score,
        key,
        ..
    } = request;
    let anchor = anchor.to_owned();
    let read = tokio::task::spawn_blocking(super::carry(move || {
        let _permit = permit;
        let rows = state
            .library
            .similar_prompt_groups(&query, &anchor, min_score)?;
        Ok::<_, library::PromptSimilarityError>(state.prompt_group_pages.insert(
            key,
            rows,
            query.limit as usize,
            Instant::now(),
        ))
    }));
    match joined(read.await) {
        Ok(Ok(page)) => similar_response(page),
        Ok(Err(library::PromptSimilarityError::TooBroad)) => refuse(
            StatusCode::UNPROCESSABLE_ENTITY,
            "prompt_groups_too_broad",
            "Narrow the Library filters to search for similar prompts.",
        ),
        Ok(Err(library::PromptSimilarityError::InvalidThreshold)) => {
            bad_works_parameter("min_score", "an integer from 0 to 10000").into_response()
        }
        Ok(Err(library::PromptSimilarityError::Library(error))) => lost(error),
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
        Router::new()
            .route("/works/prompts", get(works_prompts_list))
            .route("/works/prompts/similar", get(similar))
            .with_state(state)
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
    async fn prompt_similarity_endpoint_ranks_filtered_counts_and_retries_a_stable_snapshot() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let add = |prompt, project: &str, seed, steps| {
            let mut work = library::tests::new_work(prompt, seed);
            work.project = Some(project.into());
            work.recipe["steps"] = json!(steps);
            state.library.add(work).unwrap();
        };
        let anchor = "soft golden light over red fox in snow";
        let spaced = "soft golden light over red fox in snow ";
        let cased = "Soft golden light over red fox in snow";
        let blue = "soft golden light over blue fox in snow";
        for prompt in [
            anchor,
            spaced,
            spaced,
            cased,
            blue,
            "a cartoon of a blue fox",
            "industrial harbor",
        ] {
            add(prompt, "p1", 4, 20);
        }
        add(blue, "p2", 4, 20);
        add(blue, "p1", 5, 20);
        add(blue, "p1", 4, 30);
        let app = router(state.clone());
        let base = "/works/prompts/similar?project=p1&anchor=soft+golden+light+over+red+fox+in+snow&seed=4&steps=20&syntax=expression&q=%22red+fox%22%7C%22blue+fox%22";
        let (status, first) = response(&app, &format!("{base}&limit=2&model=mock%2Cother")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(first["algorithm"], SIMILARITY_ALGORITHM);
        assert_eq!(
            first["prompts"],
            json!([
                {"prompt": spaced, "count": 2, "score": 10000},
                {"prompt": cased, "count": 1, "score": 10000},
            ])
        );
        let cursor = first["next"].as_str().unwrap();

        add(blue, "p1", 4, 20);
        let next_url = format!(
            "{base}&model=other&model=mock&model=mock&limit=02&min_score=08000&cursor={cursor}"
        )
        .replace("project=p1", "project=%70%31");
        let last = json!({
            "algorithm": SIMILARITY_ALGORITHM,
            "prompts": [{"prompt": blue,"count": 1,"score": 8571}],
        });
        assert_eq!(
            response(&app, &next_url).await,
            (StatusCode::OK, last.clone())
        );
        assert_eq!(response(&app, &next_url).await, (StatusCode::OK, last));

        let (status, after) = response(&app, &format!("{base}&min_score=8572")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(after["prompts"], first["prompts"]);
        assert_eq!(response(&app, &format!("{base}&min_score=8572&min_technical_score=0&max_technical_score=100")).await.0, StatusCode::OK);
        assert_eq!(response(&app, &format!("{base}&min_score=8572&min_technical_score=101")).await.0, StatusCode::BAD_REQUEST);
        assert!(after.get("next").is_none());

        for changed in [
            next_url.replace("project=%70%31", "project=p2"),
            next_url.replace("min_score=08000", "min_score=9000"),
            next_url.replace("limit=02", "limit=3"),
            next_url.replace("snow&seed", "snow%20&seed"),
        ] {
            let (status, error) = response(&app, &changed).await;
            assert_eq!(status, StatusCode::CONFLICT, "{changed}: {error}");
            assert_eq!(error["error"], "prompt_groups_cursor_stale");
        }
    }

    #[tokio::test]
    async fn prompt_similarity_endpoint_validates_anchor_threshold_and_filter_bounds() {
        let root = tempfile::tempdir().unwrap();
        let app = router(AppState::new(root.path()));
        for asked in [
            "",
            "anchor=",
            "anchor=%C2%A0%20",
            "anchor=a%00b",
            "anchor=a&anchor=b",
            "anchor=a&min_score=-1",
            "anchor=a&min_score=10001",
            "anchor=a&min_score=%2B100",
            "anchor=a&min_score=1e3",
            "anchor=a&min_score=1&min_score=2",
            "anchor=a&limit=0",
            "anchor=a&limit=101",
            "anchor=a&limit=1.0",
            "anchor=a&limit=1&limit=2",
            "anchor=a&before=1",
            "anchor=a&facets=1",
            "anchor=a&prompt_exact=b",
            "anchor=a&after_count=2",
            "anchor=a&after_prompt=b",
            "anchor=a&cursor=a&cursor=b",
        ] {
            let (status, error) = response(&app, &format!("/works/prompts/similar?{asked}")).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{asked}: {error}");
            assert_eq!(error["error"], "bad_request");
        }
        for asked in [
            format!("anchor={}", "%C3%A9".repeat(MAX_ANCHOR_BYTES / 2 + 1)),
            format!("anchor=a&q={}", "a".repeat(MAX_FILTER_BYTES)),
            // Double quotes fit the decoded budget but require escaping in the internal key.
            format!("anchor=a&q={}", "%22".repeat(MAX_FILTER_BYTES / 2)),
        ] {
            let (status, error) = response(&app, &format!("/works/prompts/similar?{asked}")).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
            assert_eq!(error["error"], "bad_request");
        }
        let (status, error) =
            response(&app, "/works/prompts/similar?anchor=a&cursor=missing").await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(error["error"], "prompt_groups_cursor_stale");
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
