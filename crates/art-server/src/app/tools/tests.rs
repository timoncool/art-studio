use super::*;

#[test]
fn assistant_and_external_registry_have_identical_allowed_schemas() {
    let offered = chat_tools();
    let registry = tools();
    assert_eq!(offered.len(), registry.iter().filter(|t| Caller::Assistant.allows(t.name)).count());
    for tool in registry.iter() {
        let def = offered.iter().find(|def| def["function"]["name"] == tool.name);
        assert_eq!(def.is_some(), Caller::Assistant.allows(tool.name), "{}", tool.name);
        if let Some(def) = def {
            assert_eq!(def["function"]["parameters"], (tool.schema)(), "{}", tool.name);
        }
    }
    let search = offered.iter().find(|t| t["function"]["name"] == "catalog_search").unwrap();
    assert_eq!(search["function"]["parameters"]["properties"]["source"]["enum"][0], "community");
}


// ---------------------------------------------------------------- every route is a tool

/// The routes of build_router: (METHOD, path pattern).
fn router_routes() -> Vec<(String, String)> {
    let source = include_str!("../router.rs").replace("\r\n", "\n");
    let body = source
        .split("pub fn build_router(")
        .nth(1)
        .expect("build_router")
        .split("\n}\n")
        .next()
        .unwrap();
    let code: String = body
        .lines()
        .map(|line| line.split("//").next().unwrap_or_default())
        .collect::<Vec<_>>()
        .join("\n");
    let mut routes = Vec::new();
    for chunk in code.split(".route(").skip(1) {
        let path = chunk
            .trim_start()
            .strip_prefix('"')
            .and_then(|rest| rest.split('"').next())
            .expect("a route's path")
            .to_string();
        let handlers = chunk
            .split(".fallback(")
            .next()
            .unwrap()
            .split(".layer(")
            .next()
            .unwrap()
            .split(".with_state(")
            .next()
            .unwrap();
        for method in ["get", "post", "patch", "put", "delete"] {
            let call = format!("{method}(");
            let called = handlers
                .match_indices(&call)
                .any(|(at, _)| !handlers[..at].chars().last().is_some_and(|c| c.is_alphanumeric() || c == '_'));
            if called {
                routes.push((method.to_uppercase(), path.clone()));
            }
        }
    }
    routes
}

fn route_of(pattern: &str, path: &str) -> bool {
    let path = path.split('?').next().unwrap_or_default();
    let (wanted, given): (Vec<&str>, Vec<&str>) = (pattern.split('/').collect(), path.split('/').collect());
    wanted.len() == given.len()
        && wanted
            .iter()
            .zip(&given)
            .all(|(part, value)| part.starts_with('{') && !value.is_empty() || part == value)
}

/// Routes an agent is not given, and why.
const NOT_TOOLS: &[(&str, &str, &str)] = &[
    ("POST","/region/quote","Issues a single-use payment quote for the mask in the window, not an agent action."),
    ("POST","/v1/problem/preview","The person's draft may include private diagnostics."),
    ("POST","/v1/problem/report","Only the person using the window can publish an issue."),
    ("GET","/works/{id}/grid.png","On-demand PNG download of completed batch results."),
    ("GET","/works/{id}/progress","Preview playback or binary download, not a tool."),
    ("GET","/works/{id}/progress.gif","Preview playback or binary download, not a tool."),
    ("GET","/works/{id}/progress.webp","Preview playback or binary download, not a tool."),
    ("GET","/works/{id}/progress.mp4","Preview playback or binary download, not a tool."),
    ("GET","/works/{id}/file","Binary original or download attachment. MCP images use the display route."),
    ("POST","/works/{id}/convert","Only the person in the library can confirm replacing originals."),
    ("POST", "/assistant/chat", "SSE streaming conversation UI for the Assistant panel; MCP agents answer via assistant_requests_wait / assistant_request_answer"),
    ("POST", "/mcp/agent-llm", "Loopback OpenAI-compatible bridge used by studio internals when provider is Agent (MCP)"),
    ("POST", "/voice/start", "Microphone recording is person-only via the studio window"),
    ("POST", "/voice/stop", "Microphone recording stop and prompt dictation is person-only via the studio window"),
    ("POST", "/voice/cancel", "Microphone recording cancel is person-only via the studio window"),
    ("GET", "/editor/files/{*path}", "Serves the installed miniPaint editor files to its iframe; file delivery, not a tool."),
];

/// Arguments for every property of a tool, and one set more for each other choice of an enum.
fn samples(tool: &Tool, file: &std::path::Path) -> Vec<Value> {
    let schema = (tool.schema)();
    let properties = schema["properties"].as_object().cloned().unwrap_or_default();
    let sample = |name: &str, property: &Value| -> Value {
        if let Some(first) = property["enum"].as_array().and_then(|choices| choices.first()) {
            return first.clone();
        }
        let kind = match &property["type"] {
            Value::Array(kinds) => kinds[0].as_str().unwrap_or("string").to_string(),
            other => other.as_str().unwrap_or("string").to_string(),
        };
        match (kind.as_str(), name) {
            ("integer", _) => json!(1),
            ("number", _) => json!(1.5),
            ("boolean", _) => json!(true),
            ("array", _) if property["items"]["type"] == "integer" => json!([1]),
            ("array", n) if n.ends_with("paths") => json!([file.to_string_lossy()]),
            ("array", _) => json!(["x1"]),
            ("object", _) => json!({}),
            (_, n) if n.ends_with("path") || n == "file" => json!(file.to_string_lossy()),
            _ => json!("x1"),
        }
    };
    let base: serde_json::Map<String, Value> = properties
        .iter()
        .map(|(name, property)| (name.clone(), sample(name, property)))
        .collect();
    let mut all = vec![Value::Object(base.clone())];
    for (name, property) in &properties {
        for choice in property["enum"].as_array().into_iter().flatten().skip(1) {
            let mut other = base.clone();
            other.insert(name.clone(), choice.clone());
            all.push(Value::Object(other));
        }
    }
    all
}

/// The routes a composite tool serves by running the studio's code itself.
const COMPOSITE_ROUTES: &[(&str, &[(&str, &str)])] = &[
    ("composite:agent", &[("GET", "/mcp/status")]),
    ("composite:windows", &[("GET", "/mcp/window")]),
    ("composite:window_focus", &[("POST", "/mcp/window/focus")]),
    ("composite:window_drop", &[("POST", "/mcp/window/result")]),
    ("composite:batch", &[("POST", "/mcp")]),
];

/// The routes a tool reaches: (METHOD, path).
fn reached_by(tool: &Tool, file: &std::path::Path) -> Vec<(String, String)> {
    let mut reached = Vec::new();
    for args in samples(tool, file) {
        let Ok(call) = (tool.call)(&args) else { continue };
        if matches!(call.payload, Payload::Window { .. }) {
            continue;
        }
        if call.path.starts_with("composite:") {
            let served = COMPOSITE_ROUTES
                .iter()
                .find(|(kind, _)| *kind == call.path)
                .map(|(_, routes)| *routes)
                .unwrap_or_default();
            reached.extend(served.iter().map(|(method, path)| (method.to_string(), path.to_string())));
            continue;
        }
        reached.push((call.method.to_string(), call.path.clone()));
    }
    reached
}

#[test]
fn no_route_takes_the_folder_of_the_window_files() {
    // the window's build puts its files under `static/` (vite `build.assetsDir`); a route there would answer them
    let routes = router_routes();
    assert!(routes.len() > 30, "build_router read: {routes:?}");
    for (_, path) in &routes {
        assert!(!(path == "/static" || path.starts_with("/static/")), "the route {path} takes the window's files");
    }
    let vite = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../frontend/vite.config.ts")).unwrap();
    assert!(vite.contains("assetsDir: \"static\""), "the window's build no longer puts its files under static/");
}

#[test]
fn every_route_is_a_tool() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("clip.wav");
    std::fs::write(&file, b"x").unwrap();
    let routes = router_routes();
    assert!(routes.len() > 30, "build_router read: {routes:?}");
    let mut covered = vec![false; routes.len()];
    for tool in tools() {
        for (method, path) in reached_by(tool, &file) {
            let found: Vec<usize> = routes
                .iter()
                .enumerate()
                .filter(|(_, (m, p))| *m == method && route_of(p, &path))
                .map(|(at, _)| at)
                .collect();
            assert!(
                !found.is_empty(),
                "{} calls {method} {path}, a route the studio does not have",
                tool.name
            );
            for at in found {
                covered[at] = true;
            }
        }
    }
    let by_tool = covered.clone();
    let mut stale = Vec::new();
    for (method, path) in NOT_TOOLS.iter().map(|(method, path, _)| (method, path)) {
        let at = routes
            .iter()
            .position(|(m, p)| m == method && p == path)
            .unwrap_or_else(|| panic!("{method} {path} of NOT_TOOLS is not a route of build_router"));
        if by_tool[at] {
            stale.push(format!("{method} {path}"));
        }
        covered[at] = true;
    }
    assert!(
        stale.is_empty(),
        "these routes of NOT_TOOLS are reached by a tool: drop them from NOT_TOOLS: {stale:?}"
    );
    let missing: Vec<String> = routes
        .iter()
        .zip(&covered)
        .filter(|(_, done)| !**done)
        .map(|((method, path), _)| format!("{method} {path}"))
        .collect();
    assert!(
        missing.is_empty(),
        "these routes have no tool: give each one, or put it into NOT_TOOLS with why: {missing:#?}"
    );
}

#[test]
fn erase_tool_limits_base64_before_copying_payloads() {
    let tool = tools().iter().find(|tool| tool.name == "vision_erase").unwrap();
    let schema = (tool.schema)();
    for key in ["image_png", "mask_png"] {
        assert_eq!(schema["properties"][key]["maxLength"], crate::vision::erase::MAX_BASE64);
    }
    let mut args = json!({ "mask_png":"a", "image_png":"a" });
    args["mask_png"] = Value::String("A".repeat(crate::vision::erase::MAX_BASE64 + 1));
    assert!((tool.call)(&args).is_err());
    assert!((tool.call)(&json!({"image_png":"a"})).is_err());
    assert!((tool.call)(&json!({"image_png":"a","mask_png":"b","path":"c"})).is_err());
}

#[test]
fn local_estimates_preview_and_device_tools_keep_their_http_contracts() {
    for (name, path, args, read_only) in [
        ("cloud_estimates", "/cloud/estimates", json!({}), true),
        ("cloud_quote", "/cloud/quote", json!({"model":"cloud:openrouter:fixture/paint","prompt":"test"}), true),
        ("vision_status", "/vision/status", json!({}), true),
        ("vision_device", "/vision/device", json!({"device": "auto"}), false),
        ("vision_device", "/vision/device", json!({"device": "vulkan"}), false),
        ("vision_erase", "/vision/erase", json!({"image_png":"YWJj","mask_png":"YWJj"}), true),
        ("vision_preview", "/vision/preview", json!({"source_input":"i","box":{"x":0,"y":0,"width":1,"height":1}}), true),
        ("vision_text", "/vision/text", json!({"source_input":"i","text":"boat"}), false),
        ("detector_settings_set", "/detector/settings", json!({"tag_threshold_scale":null}), false),
        ("library_detect", "/library/detect", json!({"all":true}), false),
        ("voice_select", "/voice/select", json!({"pack":"test"}), false),
        ("minipaint_status", "/editor/status", json!({}), true),
    ] {
        let tool = tools().iter().find(|tool| tool.name == name).unwrap();
        let call = (tool.call)(&args).unwrap();
        assert_eq!(call.path, path, "{name}");
        if name == "vision_device" {
            assert_eq!((tool.schema)()["properties"]["device"]["enum"], json!(["auto", "cpu", "cuda", "vulkan"]));
        }
        assert_eq!(annotations(name)["readOnlyHint"], read_only, "{name}");
        assert_eq!(annotations(name)["openWorldHint"], false, "{name}");
        if args != json!({}) {
            assert!(matches!(call.payload, Payload::Json(body) if body == args), "{name}");
        }
    }
}

#[test]
fn optional_arguments_do_not_turn_invalid_input_into_a_different_operation() {
    let prepare = |name: &str, args: Value| {
        let tool = tools().iter().find(|tool| tool.name == name).unwrap();
        (tool.call)(&args)
    };
    for args in [json!(null), json!({"what": null}), json!({"what": []}), json!({"what": "unknown"}), json!({"wht": "errors"})] {
        assert!(prepare("jobs_clear", args).is_err());
    }
    for args in [json!({}), json!({"what": "done"}), json!({"what": "finished"}), json!({"what": "errors"}), json!({"what": "all"})] {
        let call = prepare("jobs_clear", args.clone()).unwrap();
        assert_eq!(call.path, "/jobs/clear");
        assert!(matches!(call.payload, Payload::Json(body) if body == args));
    }
    assert!(prepare("voice_install", json!({"pack": " "})).is_err());
    assert!(prepare("voice_install", json!({})).is_ok());
    assert!(prepare("library_detect", json!({"all": "false"})).is_err());
    assert!(prepare("library_detect", json!({})).is_ok());
    assert_eq!(prepare("works_similar", json!({"id": "a/b"})).unwrap().path, "/works/a%2Fb/similar?limit=20");
    assert!(prepare("works_similar", json!({"id":"w", "limit":201})).is_err());
    assert_eq!(annotations("works_similar")["readOnlyHint"], true);
    for name in ["voice_remove", "detector_preset_create", "detector_presets_rollback", "jobs_clear"] {
        assert_eq!(annotations(name)["destructiveHint"], true);
        assert_eq!(annotations(name)["readOnlyHint"], false);
    }
}

#[test]
fn every_journaled_tool_exists_and_changes_something() {
    let names: Vec<&str> = tools().iter().map(|tool| tool.name).collect();
    for (tool, verb, kind) in JOURNAL {
        assert!(names.contains(tool), "{tool} is journaled but is not a tool");
        assert_eq!(annotations(tool)["readOnlyHint"], false, "{tool} is journaled but reads only");
        assert!(!verb.is_empty() && !kind.is_empty());
    }
}

#[test]
fn the_window_has_words_for_every_journaled_change() {
    let en: Value = serde_json::from_str(include_str!("../../../../../frontend/src/locales/en.json")).unwrap();
    for (tool, verb, kind) in JOURNAL {
        assert!(en["journal"]["verb"][verb].is_string(), "{tool}: no words for the verb {verb}");
        assert!(en["journal"]["kind"][kind].is_string(), "{tool}: no words for the kind {kind}");
    }
}

#[test]
fn the_skill_appends_only_missing_commands_in_name_order() {
    let authored = "# Recipes\n\nStart with `studio_status`.\n";
    let template = &tools()[0];
    let registry = ["synthetic_zebra", "synthetic_apple", "studio_status"].map(|name| Tool {
        name,
        description: template.description,
        schema: template.schema,
        call: template.call,
    });

    let rendered = render_skill(authored, &registry);
    let appendix = rendered.strip_prefix(authored).unwrap();
    assert!(appendix.contains("`tools/list`"));
    let commands: Vec<_> = appendix.lines().filter(|line| line.starts_with("- ")).collect();
    assert_eq!(commands, ["- `synthetic_apple`", "- `synthetic_zebra`"]);
    assert!(!appendix.contains("`studio_status`"));
    assert_eq!(render_skill(authored, &registry[2..]), authored);
}

#[test]
fn every_tool_is_in_the_skill() {
    let rendered = skill();
    assert!(rendered.starts_with(AUTHORED_SKILL));
    let missing: Vec<&str> = tools()
        .iter()
        .map(|tool| tool.name)
        .filter(|name| !rendered.contains(&format!("`{name}`")))
        .collect();
    assert!(missing.is_empty(), "The rendered skill does not name {missing:?}");
}

#[test]
fn every_guide_reads_and_every_prompt_takes_its_arguments() {
    for (topic, _) in guides::TOPICS {
        let (mime, text) = resource(&format!("{}{topic}", guides::GUIDE_URI)).unwrap_or_else(|| panic!("no guide {topic}"));
        assert_eq!(mime, "text/plain");
        assert!(text.len() > 300, "{topic}: {text}");
    }
    for prompt in guides::prompts() {
        let name = prompt["name"].as_str().unwrap();
        let text =
            guides::prompt(name, &json!({ "topic": "кофе по утрам", "path": "C:/books/war.epub" })).unwrap_or_else(|| panic!("{name}"));
        assert!(
            text.contains("кофе по утрам") || text.contains("C:/books/war.epub"),
            "{name} drops its argument"
        );
    }
    assert!(resource("studio://guide/nothing").is_none());
}

#[test]
fn a_journal_line_names_what_the_agent_named() {
    assert_eq!(journal_target(&json!({ "pid": "abc", "name": " Глава 1 " })), "Глава 1");
    assert_eq!(journal_target(&json!({ "pid": "abc" })), "abc");
    assert_eq!(journal_target(&json!({})), "");
}

#[test]
fn a_journal_line_never_carries_a_key() {
    let secret = "sk-or-v1-0123456789abcdef";
    for (tool, _, kind) in JOURNAL {
        if *kind != "key" {
            continue;
        }
        for args in [
            json!({ "key": secret }),
            json!({ "api_key": secret }),
            json!({ "provider": "civitai", "api_key": secret, "key": secret }),
        ] {
            let line = journal_subject(tool, &args);
            assert!(!line.contains(secret), "{tool} journals its key: {line}");
            assert!(!line.is_empty(), "{tool} journals nothing");
        }
    }
    assert_eq!(journal_subject("openrouter_set_key", &json!({ "key": secret })), "openrouter");
    assert_eq!(journal_subject("catalog_key_set", &json!({ "provider": "civitai", "api_key": secret })), "civitai");
    assert_eq!(journal_subject("settings_set", &json!({ "key": "run_mode", "value": "local" })), "run_mode");
}

#[test]
fn the_install_tool_asks_for_one_file_or_for_several_of_a_version() {
    let body = |args: Value| art_tools::catalog_install_body(&args);
    let page = |more: Value| {
        let mut args = json!({ "source": "civitai", "entry": "9001", "version": "9200" });
        for (name, value) in more.as_object().unwrap() {
            args[name] = value.clone();
        }
        args
    };
    assert_eq!(body(page(json!({ "name": "a.safetensors", "adult": true }))).unwrap(), json!({ "source": "civitai", "entry": "9001", "version": "9200", "file": "a.safetensors", "adult": true }));
    let several = body(page(json!({ "names": ["a.safetensors", "b.safetensors", " a.safetensors "], "accept_unverified": true }))).unwrap();
    assert_eq!(several, json!({ "source": "civitai", "entry": "9001", "version": "9200", "files": ["a.safetensors", "b.safetensors"], "accept_unverified": true }));
    assert_eq!(body(page(json!({ "name": "a.safetensors", "names": ["b.safetensors"] }))).unwrap()["files"], json!(["a.safetensors", "b.safetensors"]));
    for wrong in [json!({}), json!({ "names": [] }), json!({ "names": "a.safetensors" }), json!({ "names": ["a.safetensors", 7] }), json!({ "name": " " })] {
        assert!(body(page(wrong.clone())).is_err(), "{wrong}");
    }
    let tool = catalog::tools().iter().find(|tool| tool.name == "catalog_install").unwrap();
    let schema = (tool.schema)();
    assert_eq!(schema["properties"]["names"]["type"], "array");
    for word in ["bytes", "free_bytes", "unsized", "disk_space", "need_bytes", "not_supported"] {
        assert!(tool.description.contains(word), "the tool does not say {word}");
    }
}

#[tokio::test]
async fn catalog_tools_share_the_five_sources_and_the_file_boundaries() {
    use crate::catalog::{Catalog, Fake, Reply};
    use std::sync::Arc;

    let ids = json!(["civitai", "hf", "civarchive", "modelscope", "openmodeldb"]);
    let tool = |name| tools().iter().find(|tool| tool.name == name).unwrap();
    for (name, path) in [
        ("catalog_search", "/catalog/search"),
        ("catalog_entry", "/catalog/entry"),
        ("catalog_peek", "/catalog/peek"),
        ("catalog_install", "/catalog/install"),
    ] {
        let tool = tool(name);
        let mut expected = ids.clone();
        if name == "catalog_search" {
            expected.as_array_mut().unwrap().insert(0, json!("community"));
        }
        assert_eq!((tool.schema)()["properties"]["source"]["enum"], expected);
        for source in expected.as_array().unwrap() {
            let args = json!({ "source": source, "id": "one", "entry": "one", "version": "two", "name": "three.pth" });
            let call = (tool.call)(&args).unwrap();
            assert!(route_of(path, &call.path));
            if let Payload::Json(body) = call.payload {
                assert_eq!(&body["source"], source);
            } else {
                let url = reqwest::Url::parse(&format!("http://localhost{}", call.path)).unwrap();
                assert_eq!(url.query_pairs().find(|(key, _)| key == "source").unwrap().1.as_ref(), source.as_str().unwrap());
            }
        }
    }

    let index = include_str!("../../../tests/fixtures/catalog/openmodeldb_live_1204.json");
    let mut unknown: Value = serde_json::from_str(index).unwrap();
    unknown["16x-ESRGAN"]["resources"][0]["sha256"] = Value::Null;
    let fake = Fake::new(vec![
        ("openmodeldb.info/api/v1/models.json", vec![
            Ok(Reply::ok(index)), Ok(Reply::ok(index)), Ok(Reply::ok(index)), Ok(Reply::ok(&unknown.to_string())),
        ]),
        ("modelscope.cn/openapi/v1/models/AI-ModelScope/stable-diffusion-v1-5", vec![
            Ok(Reply::ok(include_str!("../../../tests/fixtures/catalog/modelscope_entry_1204.json"))),
        ]),
        ("modelscope.cn/api/v1/models/AI-ModelScope/stable-diffusion-v1-5/revisions", vec![
            Ok(Reply::ok(include_str!("../../../tests/fixtures/catalog/modelscope_revisions_1204.json"))),
        ]),
        ("modelscope.cn/api/v1/models/AI-ModelScope/stable-diffusion-v1-5/repo/files?Revision=dc983240dd78d8251f6bbad75fd837e54006b3cc&Recursive=True", vec![
            Ok(Reply::ok(include_str!("../../../tests/fixtures/catalog/modelscope_files_1204.json"))),
        ]),
    ]);
    let root = tempfile::tempdir().unwrap();
    let mut state = crate::AppState::new(root.path());
    state.catalog = Arc::new(Catalog::with_transport(fake.clone(), None));
    let app = crate::build_router(state);

    with_api(app, async {
        let send = |name, args: Value| {
            let request = (tool(name).call)(&args).unwrap();
            async move {
                let (status, body) = call_route(request).await.unwrap();
                (status, serde_json::from_str::<Value>(&body).unwrap())
            }
        };
        let (status, listed) = send("catalog_sources", json!({})).await;
        assert_eq!(status, StatusCode::OK, "{listed}");
        let actual: Vec<_> = listed["sources"].as_array().unwrap().iter().map(|one| &one["id"]).collect();
        assert_eq!(actual, ids.as_array().unwrap().iter().collect::<Vec<_>>());
        let (status, page) = send("catalog_search", json!({ "source": "openmodeldb", "text": "esrgan" })).await;
        assert_eq!(status, StatusCode::OK, "{page}");
        assert_eq!(page["items"][0]["id"], "16x-ESRGAN");
        let (status, entry) = send("catalog_entry", json!({ "source": "openmodeldb", "id": "16x-ESRGAN" })).await;
        assert_eq!(status, StatusCode::OK, "{entry}");
        assert_eq!(entry["versions"][0]["files"][0]["compat"]["state"], "works");
        let ask = json!({ "source": "openmodeldb", "entry": "16x-ESRGAN", "version": "16x-ESRGAN", "name": "16x-ESRGAN.pth", "accept_unverified": true });
        let (status, peek) = send("catalog_peek", ask.clone()).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{peek}");
        assert_eq!(peek["error"], "not_safetensors");
        let (status, install) = send("catalog_install", ask).await;
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{install}");
        assert_eq!(install["details"]["source"], "openmodeldb");
        assert!(install["details"]["cause"].as_str().unwrap().contains("SHA-256"));
        let (status, format) = send("catalog_install", json!({
            "source": "modelscope", "entry": "AI-ModelScope/stable-diffusion-v1-5",
            "version": "dc983240dd78d8251f6bbad75fd837e54006b3cc", "name": "v1-5-pruned.ckpt",
            "accept_unverified": true,
        })).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{format}");
        assert_eq!(format["error"], "not_supported");
        assert_eq!(format["details"]["reason"], "format");
    }).await;
    assert_eq!(fake.requests().len(), 7, "metadata only; no weight or header requests");
}

#[test]
fn a_recipe_repeated_through_the_tool_carries_its_template_and_styles_so_it_is_final() {
    let tool = tools().iter().find(|tool| tool.name == "image_create").unwrap();
    let args = json!({ "model": "mock", "prompt": "ink drawing of a cat", "template": "a cat", "styles": ["s1"], "variants": "all", "negative": "blur, color" });
    let Payload::Json(body) = (tool.call)(&args).unwrap().payload else { panic!("a JSON body") };
    assert_eq!((body["template"].as_str(), body["styles"].clone(), body["variants"].as_str()), (Some("a cat"), json!(["s1"]), Some("all")));
    assert!((tool.schema)()["properties"]["template"].is_object());
}

#[test]
fn image_create_and_plan_expose_the_complete_recipe_and_forward_templates_and_embeddings() {
    let plan = tools().iter().find(|tool| tool.name == "image_plan").unwrap();
    let create = tools().iter().find(|tool| tool.name == "image_create").unwrap();
    let plan_schema = (plan.schema)();
    let mut create_schema = (create.schema)();
    let create_properties = create_schema["properties"].as_object_mut().unwrap();
    assert_eq!(create_properties.remove("project").unwrap()["type"], "string");
    assert_eq!(create_properties.remove("first").unwrap()["type"], "boolean");
    assert_eq!(create_schema, plan_schema);
    assert_eq!(plan_schema["required"], json!(["model"]));

    let properties = plan_schema["properties"].as_object().unwrap();
    assert_eq!(properties.len(), 37);
    assert_eq!(properties["auto_batch"]["type"], "boolean");
    assert_eq!(properties["auto_batch"]["default"], false);
    for (kind, names) in [
        ("string", &[
            "model", "prompt", "template", "negative_template", "variants", "negative", "operation", "seed_mode",
            "source_work", "source_input", "source_of", "mask_work", "mask_input", "sampler", "scheduler",
        ][..]),
        ("integer", &[
            "upscale_factor", "extend_left", "extend_right", "extend_top", "extend_bottom",
            "width", "height", "steps", "seed", "count", "batch_count", "batch_size", "loopback_count",
        ][..]),
        ("array", &["styles", "reference_works", "reference_inputs", "loras", "embeddings"][..]),
        ("number", &["strength", "guidance"][..]),
        ("object", &["raw"][..]),
    ] {
        for name in names {
            assert_eq!(properties[*name]["type"], kind, "{name}");
        }
    }
    for name in ["template", "negative_template"] {
        assert!(properties[name]["description"].is_string(), "{name}");
    }
    for name in ["styles", "reference_works", "reference_inputs"] {
        assert_eq!(properties[name]["items"], json!({ "type": "string" }));
    }
    assert_eq!(properties["variants"]["enum"], json!(["random", "all"]));
    assert_eq!(properties["seed_mode"]["enum"], json!(["random", "up", "locked"]));
    assert_eq!(properties["batch_size"]["maximum"], 64);
    assert_eq!(properties["batch_count"]["maximum"], 64);
    assert_eq!(properties["operation"]["enum"], json!(["create", "refine", "fill", "edit", "upscale", "extend"]));
    let lora = &properties["loras"]["items"];
    assert_eq!(lora["type"], "object");
    assert_eq!(lora["required"], json!(["asset"]));
    assert_eq!(lora["properties"]["asset"]["type"], "string");
    let weight = &lora["properties"]["weight"];
    assert_eq!(weight["type"], "number");
    assert_eq!(weight["minimum"], -4);
    assert_eq!(weight["maximum"], 4);

    let embedding = &properties["embeddings"]["items"];
    assert_eq!(embedding["type"], "object");
    assert_eq!(embedding["required"], json!(["asset", "token"]));
    assert_eq!(embedding["additionalProperties"], false);
    let fields = embedding["properties"].as_object().unwrap();
    assert_eq!(fields.len(), 2);
    assert_eq!(fields["asset"]["type"], "string");
    assert_eq!(fields["token"]["type"], "string");
    assert_eq!(fields["token"]["minLength"], 1);

    let args = json!({
        "model": "mock", "prompt": "ink drawing of a red kite", "template": "a {red|blue} kite",
        "batch_count": 3, "batch_size": 2, "auto_batch": true, "seed_mode": "random",
        "negative": "{blur}, color", "negative_template": r"{\{blur\}|grain}", "styles": ["ink"],
        "embeddings": [{ "asset": "embedding-id", "token": "<ink>" }],
    });
    let mut avoid_only = args.clone();
    avoid_only.as_object_mut().unwrap().remove("template");
    let mut empty_avoid = args.clone();
    empty_avoid["negative"] = json!("color");
    empty_avoid["negative_template"] = json!("");
    for (tool, path) in [(create, "/tasks"), (plan, "/tasks/plan")] {
        for args in [&args, &avoid_only, &empty_avoid] {
            let call = (tool.call)(args).unwrap();
            assert_eq!(call.method, axum::http::Method::POST);
            assert_eq!(call.path, path);
            let Payload::Json(body) = call.payload else { panic!("a JSON recipe") };
            assert_eq!(&body, args);
        }
    }
}

#[test]
fn task_stop_requires_a_job_id_only_for_runtime_reset() {
    let tool = tools().iter().find(|tool| tool.name == "task_stop").unwrap();
    for when in ["after_current", "now"] {
        let call = (tool.call)(&json!({"id":"series", "when":when})).unwrap();
        let Payload::Json(body) = call.payload else { panic!("a JSON stop request") };
        assert_eq!(body, json!({"when":when}));
    }
    assert!((tool.call)(&json!({"id":"series", "when":"restart_runtime"})).is_err());
    let call = (tool.call)(&json!({"id":"series", "when":"restart_runtime", "job_id":"active"})).unwrap();
    assert_eq!(call.path, "/tasks/series/stop");
    let Payload::Json(body) = call.payload else { panic!("a JSON reset request") };
    assert_eq!(body, json!({"when":"restart_runtime", "job_id":"active"}));
}

#[test]
fn task_duplicate_forwards_text_edits_as_a_merge_patch() {
    let tool = tools().iter().find(|tool| tool.name == "task_duplicate").unwrap();
    let schema = (tool.schema)();
    let examples = schema["properties"]["patch"]["examples"].as_array().unwrap();
    assert_eq!(examples.as_slice(), &[
        json!({
            "prompt": "a {red|blue} kite", "negative": r"{\{blur\}|grain}",
            "template": null, "negative_template": null, "seed": null,
        }),
        json!({
            "prompt": "a {red|blue} kite", "negative": null,
            "template": null, "negative_template": null, "seed": null,
        }),
    ]);
    for patch in examples.iter().cloned().chain(std::iter::once(json!({}))) {
        let call = (tool.call)(&json!({ "id": "original", "patch": patch })).unwrap();
        assert_eq!(call.path, "/tasks/original/duplicate");
        let Payload::Json(body) = call.payload else { panic!("a JSON patch") };
        assert_eq!(body, json!({ "patch": patch }));
    }
}

#[test]
fn image_tools_forward_loopback_count_to_the_same_recipe_contract() {
    for (name, path) in [("image_create", "/tasks"), ("image_plan", "/tasks/plan")] {
        let tool = tools().iter().find(|tool| tool.name == name).unwrap();
        let call = (tool.call)(&json!({
            "model": "mock", "operation": "refine", "source_work": "original", "loopback_count": 3
        }))
        .unwrap();
        assert_eq!(call.path, path);
        let Payload::Json(body) = call.payload else { panic!("a JSON recipe") };
        assert_eq!(body["loopback_count"], 3);
        assert_eq!(body["source"]["work"], "original");
        assert!(body.get("count").is_none());
        let schema = (tool.schema)();
        assert_eq!(schema["properties"]["loopback_count"]["minimum"], 1);
        assert_eq!(schema["properties"]["loopback_count"]["maximum"], 64);

        let Payload::Json(default_body) = (tool.call)(&json!({ "model": "mock" })).unwrap().payload
        else {
            panic!("a JSON recipe")
        };
        assert!(default_body.get("loopback_count").is_none());
    }
}

#[test]
fn the_tools_that_change_prompts_are_journaled_with_words_the_window_has() {
    for name in ["wildcard_put", "wildcards_delete", "wildcards_import", "style_create", "style_update", "style_delete", "styles_import", "style_render_preview"] {
        assert!(JOURNAL.iter().any(|(tool, _, _)| *tool == name), "{name} is not journaled");
    }
}

#[test]
fn image_create_hands_first_to_the_route_as_it_was_given() {
    let tool = tools().iter().find(|tool| tool.name == "image_create").unwrap();
    for first in [json!("true"), json!(1), json!(true)] {
        let call = (tool.call)(&json!({ "model": "mock", "first": first })).unwrap();
        let Payload::Json(body) = call.payload else { panic!("a task is made with a JSON body") };
        assert_eq!(body["first"], first);
    }
    let call = (tool.call)(&json!({ "model": "mock", "first": null })).unwrap();
    let Payload::Json(body) = call.payload else { panic!("a task is made with a JSON body") };
    assert!(body.get("first").is_none());
}

#[tokio::test]
async fn neighboring_mcp_discovers_image_forms_and_refuses_edit_without_a_source() {
    let root = tempfile::tempdir().unwrap();
    let app = crate::build_router(crate::AppState::new(root.path()));
    let health = app.clone().oneshot(
        Request::builder()
            .uri("/health")
            .header(header::HOST, "127.0.0.1:8798")
            .body(Body::empty())
            .unwrap(),
    ).await.unwrap();
    assert_eq!(health.status(), StatusCode::OK);
    let health: Value = serde_json::from_slice(&reply_of(health).await.unwrap().bytes).unwrap();
    assert_eq!(crate::app::service::DEFAULT_PORT, 8798);
    assert_eq!(health["app"], "art-studio");
    assert_eq!(health["status"], "ok");

    let rpc = |method: &'static str, params: Value| {
        let app = app.clone();
        async move {
            let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
            let response = app.oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/mcp")
                    .header(header::HOST, "127.0.0.1:8798")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            ).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            serde_json::from_slice::<Value>(&reply_of(response).await.unwrap().bytes).unwrap()
        }
    };

    let listed = rpc("tools/list", json!({})).await;
    let listed = listed["result"]["tools"].as_array().unwrap();
    let tool = |name: &str| listed.iter().find(|tool| tool["name"] == name).unwrap();
    assert_eq!(tool("models_list")["inputSchema"], tool("image_models")["inputSchema"]);
    assert_eq!(tool("models_list")["annotations"]["readOnlyHint"], true);

    for name in ["vision_select", "vision_text"] {
        let schema = &tool(name)["inputSchema"];
        assert_eq!(schema["properties"]["source_input"]["type"], "string");
        assert_eq!(schema["anyOf"], json!([{ "required": ["source_work"] }, { "required": ["source_input"] }]));
    }
    assert_eq!(tool("vision_text")["inputSchema"]["required"], json!(["text"]));

    let create = &tool("image_create")["inputSchema"];
    assert_eq!(create["required"], json!(["model"]));
    assert_eq!(create["properties"]["operation"]["default"], "create");
    assert_eq!(create["properties"]["prompt"]["type"], "string");
    assert_eq!(create["properties"]["width"]["type"], "integer");
    assert_eq!(create["properties"]["height"]["type"], "integer");
    assert_eq!(create["allOf"][0]["then"]["oneOf"], json!([
        { "required": ["source_work"] },
        { "required": ["source_input"] }
    ]));

    let edit = &tool("image_edit")["inputSchema"];
    assert_eq!(edit, &tool("region_edit")["inputSchema"]);
    assert_eq!(edit["required"], json!(["source_work", "mask_input", "operation", "options"]));
    assert_eq!(edit["properties"]["options"]["required"], json!(["model", "strength"]));
    assert_eq!(edit["properties"]["area"]["properties"]["context"]["default"], "auto");

    for name in ["image_edit", "region_edit"] {
        let response = rpc("tools/call", json!({
            "name": name,
            "arguments": { "mask_input": "mask", "operation": "fill", "options": { "model": "mock", "strength": 0.5 } }
        })).await;
        assert_eq!(response["result"]["isError"], true, "{response}");
        let error: Value = serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(error["error"], "region_invalid");
    }
}

#[test]
fn neighboring_mcp_aliases_use_the_existing_routes_and_payloads() {
    let tool = |name: &str| tools().iter().find(|tool| tool.name == name).unwrap();
    for name in ["models_list", "image_models"] {
        let call = (tool(name).call)(&json!({})).unwrap();
        assert_eq!(call.method, Method::GET);
        assert_eq!(call.path, "/models");
        assert!(matches!(call.payload, Payload::None));
    }

    let args = json!({
        "source_work": "original", "source_input": "composite", "mask_input": "mask", "pid": "project",
        "operation": "fill", "options": { "model": "mock", "strength": 0.5, "prompt": "sky" },
        "area": { "context": "selection_bounds" }
    });
    for name in ["image_edit", "region_edit"] {
        let call = (tool(name).call)(&args).unwrap();
        assert_eq!(call.method, Method::POST);
        assert_eq!(call.path, "/region/edit");
        let Payload::Json(body) = call.payload else { panic!("a region edit takes a JSON body") };
        assert_eq!(body, args);
    }
}
