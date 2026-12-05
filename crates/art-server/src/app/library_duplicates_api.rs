//! Project-scoped groups of works that have identical decoded pixels.

use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde_json::json;

use super::create_api::{bad_works_parameter, color_index_response, lost, works_color_query};
use super::fail::Fail;
use super::http::joined;
use crate::{library, AppState};

const MAX_CURSOR_BYTES: usize = 1024;

fn filter_key(query: &library::Query) -> String {
    blake3::hash(format!("{query:?}").as_bytes())
        .to_hex()
        .to_string()
}

fn cursor_error() -> Fail {
    bad_works_parameter("cursor", "a continuation token for these work filters")
}

fn decode_cursor(token: &str, key: &str) -> Result<library::ExactDuplicateCursor, Fail> {
    if token.is_empty() || token.len() > MAX_CURSOR_BYTES {
        return Err(cursor_error());
    }
    let bytes = URL_SAFE_NO_PAD.decode(token).map_err(|_| cursor_error())?;
    let (version, scope, project, digest): (u8, String, Option<String>, String) =
        serde_json::from_slice(&bytes).map_err(|_| cursor_error())?;
    if version != 1
        || scope != key
        || digest.len() != 64
        || !digest
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        || project
            .as_ref()
            .is_some_and(|id| id.trim().is_empty() || id.contains('\0'))
    {
        return Err(cursor_error());
    }
    Ok(library::ExactDuplicateCursor { project, digest })
}

fn duplicate_query(
    asked: &[(String, String)],
) -> Result<
    (
        library::Query,
        String,
        Option<library::ExactDuplicateCursor>,
    ),
    Fail,
> {
    for field in ["before", "facets", "purpose"] {
        if asked.iter().any(|(name, _)| name == field) {
            return Err(bad_works_parameter(
                field,
                "unavailable for duplicate groups",
            ));
        }
    }
    let (mut query, _) = works_color_query(asked)?;
    query.limit = match asked.iter().find(|(name, _)| name == "limit") {
        None => 30,
        Some((_, value)) => value
            .parse::<u32>()
            .ok()
            .filter(|parsed| {
                value.bytes().all(|byte| byte.is_ascii_digit()) && (1..=100).contains(parsed)
            })
            .ok_or_else(|| bad_works_parameter("limit", "an integer from 1 to 100"))?,
    };
    query.model.sort_unstable();
    query.model.dedup();
    query.operation.sort_unstable();
    query.operation.dedup();

    let key = filter_key(&query);
    let mut cursors = asked.iter().filter(|(name, _)| name == "cursor");
    let after = cursors
        .next()
        .map(|(_, token)| decode_cursor(token, &key))
        .transpose()?;
    if cursors.next().is_some() {
        return Err(cursor_error());
    }
    Ok((query, key, after))
}

pub(super) async fn list(
    State(state): State<AppState>,
    Query(asked): Query<Vec<(String, String)>>,
) -> Response {
    let (query, key, after) = match duplicate_query(&asked) {
        Ok(request) => request,
        Err(error) => return error.into_response(),
    };
    let library = state.library.clone();
    match joined(
        tokio::task::spawn_blocking(move || library.query_duplicate_groups(&query, after.as_ref()))
            .await,
    ) {
        Ok(Ok(Ok(page))) => {
            let next = page.groups.last().filter(|_| page.has_more).map(|group| {
                URL_SAFE_NO_PAD.encode(json!([1, key, group.project, group.digest]).to_string())
            });
            Json(json!({ "groups": page.groups, "next_cursor": next })).into_response()
        }
        Ok(Ok(Err(indexing))) => color_index_response(indexing),
        Ok(Err(error)) => lost(error),
        Err(response) => response,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pairs(values: &[(&str, &str)]) -> Vec<(String, String)> {
        values
            .iter()
            .map(|(key, value)| ((*key).into(), (*value).into()))
            .collect()
    }

    #[test]
    fn continuation_applies_to_the_same_filters_only() {
        let (_, key, _) = duplicate_query(&pairs(&[("model", "a,b"), ("seed", "7")]))
            .ok()
            .unwrap();
        let digest = "a".repeat(64);
        let token = URL_SAFE_NO_PAD.encode(json!([1, key, null, digest]).to_string());
        let (query, _, received) = duplicate_query(&pairs(&[
            ("seed", "7"),
            ("model", "b"),
            ("model", "a"),
            ("cursor", &token),
        ]))
        .ok()
        .unwrap();
        assert_eq!(query.limit, 30);
        assert_eq!(
            received.unwrap(),
            library::ExactDuplicateCursor {
                project: None,
                digest
            }
        );
        assert!(duplicate_query(&pairs(&[("seed", "8"), ("cursor", &token)])).is_err());
    }

    #[test]
    fn malformed_continuations_and_unrelated_controls_are_rejected() {
        for item in [
            ("cursor", "bad token"),
            ("before", "4"),
            ("purpose", "all"),
            ("facets", "1"),
            ("limit", "0"),
            ("limit", "101"),
            ("limit", "+3"),
        ] {
            assert!(
                duplicate_query(&pairs(&[item])).is_err(),
                "accepted {item:?}"
            );
        }
    }
}
