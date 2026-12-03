use super::{get, id_only, segment, text, Tool};

pub(super) fn tools() -> Vec<Tool> {
    vec![Tool {
        name: "work_uses",
        description: "List the boards and retained Canvas steps that reference a Library work. An existing unreferenced work has an empty uses array; unreadable projects cause an error.",
        schema: || id_only("id", "work id (works_list)"),
        call: |args| get(format!("/works/{}/uses", segment(&text(args, "id")?))),
    }]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::library_uses_api::work_uses;
    use crate::documents::SaveReason;
    use crate::library::tests::new_work;
    use crate::AppState;
    use axum::body::{to_bytes, Body};
    use axum::http::{Method, Request, StatusCode};
    use axum::routing::get as read;
    use axum::Router;
    use serde_json::{json, Value};
    use tower::ServiceExt;

    async fn request(router: &Router, method: Method, path: &str) -> (StatusCode, Value) {
        let request = Request::builder().method(method).uri(path).body(Body::empty()).unwrap();
        let response = router.clone().oneshot(request).await.unwrap();
        let (parts, body) = response.into_parts();
        let body = to_bytes(body, 1 << 20).await.unwrap();
        (parts.status, serde_json::from_slice(&body).unwrap())
    }

    #[tokio::test]
    async fn work_uses_http_and_mcp_report_exact_references() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(root.path());
        let work = state.library.add(new_work("referenced", 70)).unwrap();
        let unused = state.library.add(new_work("unreferenced", 71)).unwrap();
        let canvas = state.projects.canvas_open_work(&state.library, None, &work.id).unwrap();
        let mut descriptor = state.projects.canvas_get(&canvas.pid, &canvas.id, None).unwrap().document;
        descriptor.work_ids.clear();
        let save = state.projects.canvas_prepare(
            &state.library, &canvas.pid, &canvas.id, canvas.head.clone(), SaveReason::Edit, descriptor,
        ).unwrap();
        let edited = state.projects.canvas_commit(&canvas.pid, &canvas.id, save).unwrap();
        assert_ne!(edited.head, canvas.head);

        let second_project = state.projects.create(Some("Second")).unwrap();
        let (_, first) = state.projects.board_create(&canvas.pid, "First", vec![work.id.clone(), work.id.clone()]).unwrap();
        let (_, second) = state.projects.board_create(&second_project.id, "Second", vec![work.id.clone()]).unwrap();
        let mut boards = [(canvas.pid.as_str(), first.id.as_str()), (second_project.id.as_str(), second.id.as_str())];
        boards.sort_unstable();
        let mut expected: Vec<_> = boards.into_iter().map(|(pid, board_id)| json!({
            "kind": "board", "pid": pid, "board_id": board_id,
        })).collect();
        expected.push(json!({
            "kind": "canvas", "pid": canvas.pid, "document_id": canvas.id, "step_id": canvas.head,
        }));

        let router = Router::new().route("/works/{id}/uses", read(work_uses)).with_state(state);
        let tool = tools().into_iter().find(|tool| tool.name == "work_uses").unwrap();
        let referenced = json!({ "id": work.id, "uses": expected });
        let empty = json!({ "id": unused.id, "uses": [] });
        let missing = "00000000000000000000000000000000";
        for (id, status, expected) in [
            (work.id.as_str(), StatusCode::OK, Some(referenced)),
            (unused.id.as_str(), StatusCode::OK, Some(empty)),
            (missing, StatusCode::NOT_FOUND, None),
        ] {
            let actual = request(&router, Method::GET, &format!("/works/{id}/uses")).await;
            assert_eq!(actual.0, status, "{:?}", actual.1);
            if let Some(expected) = expected {
                assert_eq!(actual.1, expected);
            } else {
                assert_eq!(actual.1["error"], "work_not_found");
            }
            let call = (tool.call)(&json!({ "id": id })).unwrap();
            assert_eq!(request(&router, call.method, &call.path).await, actual);
        }

        let broken = root.path().join("data/projects/Broken");
        std::fs::create_dir(&broken).unwrap();
        std::fs::write(broken.join("project.json"), "{").unwrap();
        let actual = request(&router, Method::GET, &format!("/works/{}/uses", unused.id)).await;
        assert_eq!(actual.0, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(actual.1["error"], "project_bad_json");
        let call = (tool.call)(&json!({ "id": unused.id })).unwrap();
        assert_eq!(request(&router, call.method, &call.path).await, actual);

        let absent = request(&router, Method::GET, &format!("/works/{missing}/uses")).await;
        assert_eq!(absent.0, StatusCode::NOT_FOUND);
        assert_eq!(absent.1["error"], "work_not_found");
        let call = (tool.call)(&json!({ "id": missing })).unwrap();
        assert_eq!(request(&router, call.method, &call.path).await, absent);
    }
}
