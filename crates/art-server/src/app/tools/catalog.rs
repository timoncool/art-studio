use super::*;

pub(super) fn tools() -> &'static [Tool] {
    static TOOLS: OnceLock<Vec<Tool>> = OnceLock::new();
    TOOLS.get_or_init(|| {
        let mut all = vec![
            // ---------------------------------------------------------------- the studio
            Tool {
                name: "studio_status",
                description: "What the studio is doing now, in one short summary: the jobs running or waiting with their stage and percent, the last finished ones, a models download in progress, and whether the required components are installed. Call it first.",
                schema: nothing,
                call: |_| composite("status"),
            },
            Tool {
                name: "studio_wait",
                description: "Wait for work to finish instead of polling: a job (job_id a tool returned), or until the studio is idle (until: idle) or a models download ends (until: download). It answers when the work ends or after seconds (30 by default, 55 at most) with where the work stands; call it again to keep waiting.",
                schema: || object(json!({ "job_id": { "type": "string" }, "until": { "type": "string", "enum": ["idle", "download"] }, "seconds": { "type": "integer", "minimum": 1, "maximum": 55 } }), &[]),
                call: |_| composite("wait"),
            },
            Tool {
                name: "studio_system",
                description: "The graphics card, its used and free video memory, load, temperature and power, and the computer's and the studio's RAM: check them before a long job.",
                schema: nothing,
                call: |_| get("/hw/snapshot".into()),
            },
            Tool {
                name: "studio_paths",
                description: "Where the studio keeps its data on this computer: data_dir, projects_dir (a folder per project), models_dir.",
                schema: nothing,
                call: |_| get("/app/paths".into()),
            },
            // ---------------------------------------------------------------- jobs
            Tool {
                name: "jobs_list",
                description: "The studio's jobs, running, waiting and lately finished: id, kind, project, status, stage, message, percent, place in the queue, and the result or the error. pid narrows them to one project.",
                schema: || object(json!({ "pid": pid() }), &[]),
                call: |args| get(format!("/jobs{}", query(&[("pid", given(args, "pid"))]))),
            },
            Tool {
                name: "job_get",
                description: "One job: its status (queued, running, done, error, cancelled), kind, project, stage, message, percent, and its result or its error.",
                schema: || id_only("job_id", "job id a tool returned"),
                call: |args| get(format!("/jobs/{}", segment(&text(args, "job_id")?))),
            },
            Tool {
                name: "job_cancel",
                description: "Cancel a job: a waiting one never starts, a running one stops at its next step and ends as cancelled (it shows cancelling until the engine has stopped).",
                schema: || id_only("job_id", "job id a tool returned"),
                call: |args| post(format!("/jobs/{}/cancel", segment(&text(args, "job_id")?)), json!({})),
            },
            // ---------------------------------------------------------------- components and settings
            Tool {
                name: "models_status",
                description: "Every component the studio downloads or needs from the system: whether it is installed, its size, what is on disk, the video memory it takes, whether it is required, and whether the required set is ready (ready, driver_ok). Download what is missing with models_download.",
                schema: nothing,
                call: |_| get("/setup/status".into()),
            },
            Tool {
                name: "models_download",
                description: "Download components by id (from models_status). It runs in the background beside the jobs, not as a job: studio_wait until download waits for it, models_status shows it. A paused or interrupted download resumes where it stopped. In the mode without the network (setting offline=on) a file of the catalogue of families is refused with offline. A file of that catalogue is never written over what is at its place: where an earlier revision is on disk it is left out and named in outdated unless update is true (the old file then goes to the recycle bin first), and where a file the catalogue does not know is at its place it is left out and named in unrecognised whatever update says; a file of exactly the pinned size is read whole first (once, which takes a while for a large file) and told by its SHA-256, so another file of the same size is not written over either. When nothing else was asked the call is refused with update_needs_consent or unrecognised_file (details: outdated, unrecognised). Ask the person before update true.",
                schema: || object(json!({ "ids": ids("component ids from models_status"), "update": { "type": "boolean", "description": "also replace files of the catalogue that are an earlier revision; the old files go to the recycle bin" } }), &["ids"]),
                call: |args| {
                    let mut body = json!({ "ids": args.get("ids").cloned().unwrap_or_default() });
                    if let Some(update) = args.get("update") {
                        body["update"] = update.clone();
                    }
                    post("/setup/download".into(), body)
                },
            },
            Tool {
                name: "models_cancel_download",
                description: "Pause the running download: what came is kept, and models_download with the same ids continues from there.",
                schema: nothing,
                call: |_| post("/setup/cancel".into(), json!({})),
            },
            Tool {
                name: "models_remove",
                description: "Delete downloaded components by id (from models_status) with what is partly downloaded, to free disk space. Answers what was removed, the bytes freed, the errors and the new status.",
                schema: || object(json!({ "ids": ids("component ids from models_status") }), &["ids"]),
                call: |args| post("/setup/remove".into(), json!({ "ids": args.get("ids").cloned().unwrap_or_default() })),
            },
            Tool {
                name: "models_folder_open",
                description: "Open the models folder in the file manager, for the user; answers its path.",
                schema: nothing,
                call: |_| post("/setup/open-models".into(), json!({})),
            },
            Tool {
                name: "models_import",
                description: "Take model files already on this computer instead of downloading them: every component found in the folder is copied into the studio's models; id limits it to one component. Answers what was imported and the new status.",
                schema: || object(json!({ "path": { "type": "string", "description": "folder with the model files" }, "id": { "type": "string", "description": "one component id from models_status" } }), &["path"]),
                call: |args| {
                    let mut body = json!({ "path": text(args, "path")? });
                    if let Some(id) = args.get("id").and_then(Value::as_str) {
                        body["id"] = id.into();
                    }
                    post("/setup/import".into(), body)
                },
            },
            Tool {
                name: "settings_get",
                description: "The studio's settings as they are now: where the local engine runs (local_backend: auto, gpu, vulkan, cpu), the graphics card (gpu_index), the run mode (run_mode: local, cloud, mixed), the cloud's daily limit, the proxy without its password, and whether an OpenRouter key is set. Secrets are never shown.",
                schema: nothing,
                call: |_| get("/engine/settings".into()),
            },
            Tool {
                name: "detector_settings_get",
                description: "Library image detector settings: enabled flag (off by default), checks, preset and tag threshold scale. Only detection signals and labels, never moderation decisions.",
                schema: nothing,
                call: |_| get("/detector/settings".into()),
            },
            Tool {
                name: "detector_status",
                description: "Library image detector status: enabled flag, active preset, model files present with sizes, labels version, installed signed and user presets and whether a previous preset pack can be rolled back. Detection data only, never moderation decisions.",
                schema: nothing,
                call: |_| get("/detector/status".into()),
            },
            Tool {
                name: "detector_presets_list",
                description: "Library image detector presets: built-in library, signed catalogue presets and user presets with title, version and active flag; rollback_available tells whether a previous signed pack or user preset version exists.",
                schema: nothing,
                call: |_| get("/detector/presets".into()),
            },
            Tool {
                name: "detector_preset_create",
                description: "Create a user detector preset under models/presets/user-*.json by copying a base preset (library, signed or user id) and applying title, checks, limits, tag_threshold_scale and label_sets overrides. label_sets are custom label facets scored by MobileCLIP2 text prompts, e.g. animals: sheep/dog/cat or colors: white/black/red. Answers {preset}.",
                schema: || object(json!({
                    "title": { "type": "string", "description": "user preset title, up to 80 bytes" },
                    "base": { "type": "string", "description": "preset id to copy: library (default), a signed preset id or a user id" },
                    "id": { "type": "string", "description": "optional user- id, lowercase letters, digits, dots, dashes or underscores" },
                    "update": { "type": "boolean", "description": "update this existing user preset id in place, keeping .previous for rollback" },
                    "checks": { "type": "object", "description": "booleans for levels, categories, tags, signals, embedding, boxes, quality" },
                    "limits": { "type": "object", "description": "max_tags and max_boxes, 0..1000" },
                    "tag_threshold_scale": { "type": "number", "description": "tag threshold scale in (0, 1]" },
                    "label_sets": { "type": ["array", "null"], "description": "custom label sets: [{id,title?,multi?,labels:[{id,title?,prompt,threshold?}]}]; threshold is cosine similarity 0..1 (default 0.1), multi=false keeps only the best label" },
                }), &["title"]),
                call: |args| post("/detector/presets".into(), args.clone()),
            },
            Tool {
                name: "detector_presets_rollback",
                description: "Roll back the detector preset pack and changed user presets to their previous versions (.previous files restored). Answers restored count.",
                schema: nothing,
                call: |_| post("/detector/presets/rollback".into(), json!({})),
            },
            Tool {
                name: "works_similar",
                description: "Works closest to this one by the detector vector (cosine similarity); detection data only, no moderation. Answers {works:[{id, score}]}.",
                schema: || object(json!({ "id": { "type": "string", "description": "work id" }, "limit": { "type": "integer", "minimum": 1, "maximum": 200, "description": "1..200, default 20" } }), &["id"]),
                call: |args| {
                    let id = text(args, "id")?;
                    let limit = match args.get("limit") {
                        Some(value) => value.as_u64().filter(|n| (1..=200).contains(n)).ok_or("limit: expected 1..200")?,
                        None => 20,
                    };
                    get(format!("/works/{}/similar?limit={limit}", segment(&id)))
                },
            },
            Tool {
                name: "work_detect",
                description: "Queue one library work for detection now (rating, categories, tags, signals, boxes, vector). Detection data only, no moderation; requires the detector enabled in settings. Answers {queued: work ID, added: 0 or 1}.",
                schema: || id_only("id", "work id"),
                call: |args| post(format!("/works/{}/detect", segment(&text(args, "id")?)), json!({})),
            },
            Tool {
                name: "library_detect",
                description: "Queue library works for detection: by default each work missing a report for at least one active preset; with all=true every work in the library, to rescan after updating models or preset. The worker pool runs several works in parallel. Detection data only, no moderation. Answers {queued, total, skipped, remaining, workers}.",
                schema: || object(json!({ "all": { "type": "boolean", "description": "rescan every work in the library, not only works without a report" } }), &[]),
                call: |args| {
                    let all = args.get("all").map(|value| value.as_bool().ok_or("all: expected boolean")).transpose()?.unwrap_or(false);
                    post("/library/detect".into(), json!({ "all": all }))
                },
            },
            Tool {
                name: "detector_settings_set",
                description: "Change library image detector settings: enabled=true|false, preset (primary preset id), extra_presets (additional preset ids scanned alongside the primary one, each with its own label_sets and checks), tag_threshold_scale in (0,1] or null to clear, checks={levels,categories,tags,signals,embedding,boxes,quality}, limits={max_tags,max_boxes}.",
                schema: || object(json!({ "enabled": { "type": ["boolean", "null"] }, "preset": { "type": "string" }, "extra_presets": { "type": ["array", "null"], "description": "additional preset ids scanned alongside the primary preset; null clears" }, "tag_threshold_scale": { "type": ["number", "null"], "exclusiveMinimum": 0, "maximum": 1 }, "checks": { "type": "object" }, "limits": { "type": ["object", "null"], "description": "max_tags and max_boxes, 0..1000; null clears the override" } }), &[]),
                call: |args| post("/detector/settings".into(), args.clone()),
            },
            Tool {
                name: "settings_set",
                description: "Change one setting to a text value: local_backend=auto|gpu|vulkan|cpu, gpu_index=auto|<number>, cloud_daily_limit_usd=<number, 0 for no limit>, stall_seconds=<30 to 86400: how long a running picture may say nothing before it is stopped as engine_stalled, 600 by default>, offline=on|off (the mode without the network: nothing is asked of any address, see network_status), download_limit_kbps=<kilobytes per second shared by all downloads, 0 for no limit>, families_url=default|<https address the catalogue of families is refreshed from, without a login, a query or a fragment: the address is shown and logged, so it must carry no key>; the memory rules (memory_status shows them): memory_mode=auto|ram|disk (auto keeps the whole model on the card or stops the launch with the ways out; ram (default) lets what the card does not hold lie in the computer's memory; disk also lets what the memory does not hold be read from the disk), vram_reserve_mb=<512 to 16384: memory left free on the card, 2048 by default>, vram_limit_mb=<0 for none, or 1024 to 1048576: the card counts as one of this size>, idle_unload_seconds=<queue (default) to unload when the queue empties, 0 for never, or 60 to 86400 idle seconds>, pin_model=on|off (a pinned model is not unloaded for being idle), weights=quant|full (full takes the full weights of a model when they are on disk), quant.<family>=<quantization of that family>|auto (the quantization a model of the catalogue runs with once its files are on disk; auto lets the card choose). Use cloud_policy_set for the run mode and routes. Keys and the proxy have tools of their own. Answers the settings after the change.",
                schema: || object(json!({ "key": { "type": "string" }, "value": { "type": "string" } }), &["key", "value"]),
                call: |args| {
                    let key = text(args, "key")?;
                    if key == "or_key" {
                        return Err("The OpenRouter key is set with openrouter_set_key.".into());
                    }
                    if key == "proxy_url" {
                        return Err("The proxy's address is set with proxy_settings_set.".into());
                    }
                    let value = match args.get("value") {
                        Some(Value::String(value)) => value.clone(),
                        Some(Value::Bool(on)) => (if *on { "1" } else { "0" }).to_string(),
                        Some(Value::Number(number)) => number.to_string(),
                        _ => return Err("'value' is required".into()),
                    };
                    post("/engine/select".into(), json!({ "key": key, "value": value }))
                },
            },
            Tool {
                name: "engine_presets_get",
                description: "The hardware presets (by the card's memory, a card without CUDA, the processor, the cloud, local and cloud together), this computer's card, video memory and RAM, the preset recommended for it with the reason, and the preset the settings are on now (custom when none gives them).",
                schema: nothing,
                call: |_| get("/engine/presets".into()),
            },
            Tool {
                name: "engine_preset_apply",
                description: "Apply a hardware preset (id from engine_presets_get). Answers the settings it changed.",
                schema: || id_only("id", "preset id from engine_presets_get"),
                call: |args| post("/engine/preset".into(), json!({ "id": text(args, "id")? })),
            },
            Tool {
                name: "proxy_test",
                description: "Check, before saving, whether Hugging Face (model downloads) and OpenRouter (the cloud) are reachable: mode custom (default) through the proxy at url, mode system through the system's proxy, mode off directly. kind gives the scheme of an address written without one; password is the proxy's password when the address has a login. Answers ok, hf, openrouter and the errors.",
                schema: || {
                    object(
                        json!({
                            "mode": { "type": "string", "enum": ["custom", "system", "off"] },
                            "kind": { "type": "string", "enum": ["http", "https", "socks5", "socks4"] },
                            "url": { "type": "string" },
                            "password": { "type": "string" },
                        }),
                        &[],
                    )
                },
                call: |args| {
                    let mut body = json!({ "url": args.get("url").and_then(Value::as_str).unwrap_or_default() });
                    for field in ["mode", "kind", "password"] {
                        if let Some(value) = args.get(field).and_then(Value::as_str) {
                            body[field] = value.into();
                        }
                    }
                    post("/engine/proxy/test".into(), body)
                },
            },
            Tool {
                name: "proxy_settings_get",
                description: "The proxy all the studio's traffic goes through (model downloads, the cloud): mode (system, custom - its own address, off - direct), kind, its address without the password, whether a password is stored, and why a saved address cannot be read, if it cannot.",
                schema: nothing,
                call: |_| get("/engine/proxy/settings".into()),
            },
            Tool {
                name: "proxy_settings_set",
                description: "Set the proxy: mode system, custom (the address in url) or off (direct); kind (http, https, socks5, socks4) for an address written without a scheme; url in any seller's notation; password stored apart from the address, null removes it. The route changes at once, without a restart.",
                schema: || {
                    object(
                        json!({
                            "mode": { "type": "string", "enum": ["system", "custom", "off"] },
                            "kind": { "type": "string", "enum": ["http", "https", "socks5", "socks4"] },
                            "url": { "type": "string" },
                            "password": { "type": ["string", "null"] },
                        }),
                        &[],
                    )
                },
                call: |args| send(Method::PUT, "/engine/proxy/settings".into(), body_without(args, &[])),
            },
            // ---------------------------------------------------------------- OpenRouter
            Tool {
                name: "openrouter_status",
                description: "Whether an OpenRouter key is set for the cloud and where it comes from (the studio's store or an environment variable). The key itself is never shown.",
                schema: nothing,
                call: |_| get("/engine/openrouter/settings".into()),
            },
            Tool {
                name: "openrouter_set_key",
                description: "Set the OpenRouter key the cloud uses: OpenRouter checks it first and it is stored only if it works. It is never shown back.",
                schema: || id_only("key", "the OpenRouter API key, sk-or-..."),
                call: |args| send(Method::PUT, "/engine/openrouter/settings".into(), json!({ "api_key": text(args, "key")? })),
            },
            Tool {
                name: "openrouter_delete_key",
                description: "Remove the stored OpenRouter key; the cloud stops until a key is set again.",
                schema: nothing,
                call: |_| send(Method::DELETE, "/engine/openrouter/settings".into(), json!({})),
            },
            Tool {
                name: "openrouter_verify",
                description: "Check an OpenRouter key without storing it: whether it works, its label, limit and usage.",
                schema: || id_only("key", "the OpenRouter API key, sk-or-..."),
                call: |args| post("/engine/openrouter/verify".into(), json!({ "key": text(args, "key")? })),
            },
        ];
        all.extend(window::tools());
        all.extend(art_tools::tools());
        all.extend([
            Tool { name: "models_list", ..art_tools::IMAGE_MODELS },
            Tool { name: "image_edit", ..art_tools::REGION_EDIT },
        ]);
        all.extend(prompt_groups_tools::tools());
        all.extend(library_duplicates_tools::tools());
        all.extend(control_tools::tools());
        all.extend(cloud_policy_tools::tools());
        all.extend(first_run_tools::tools());
        all.extend(project_tools::tools());
        all.extend(queue_tools::tools());
        all.extend(grid_tools::tools());
        all.extend(prompt_tools::tools());
        all.extend(studio_tools::tools());
        all.extend(shell_tools::tools());
        all.extend(pose_tools::tools());
        all.extend(pipeline_tools::tools());
        all.extend(plugins_tools::tools());
        all.extend(text_fonts_tools::tools());
        all.extend(guides::tools());
        all.extend(assistant::tools());
        all.extend([
            Tool {
                name: "assistant_status",
                description: "Built-in VLM assistant status: selected provider (local/agent/openrouter/external), installed llama-server runtimes, Qwen3.5-4B / LFM3-VL models, auto-detected shared Qwen encoders from models/image, running state and download progress.",
                schema: nothing,
                call: |_| get("/assistant/status".into()),
            },
            Tool {
                name: "assistant_openrouter_models",
                description: "Read the configured OpenRouter account's text chat models (id, name, context_length, vision, tools). Network required. Sends no messages and makes no changes.",
                schema: nothing,
                call: |_| get("/assistant/openrouter/models".into()),
            },
            Tool {
                name: "assistant_settings_set",
                description: "Update built-in assistant settings: provider (local, agent, openrouter, external), model_id (auto, qwen35-4b-uncensored, qwen35-4b, qwen35-2b-uncensored, lfm3-vl-2b, or shared:<file>), runtime_backend, external_url, external_model, openrouter_model.",
                schema: || object(json!({
                    "provider": { "type": "string", "enum": ["local", "agent", "openrouter", "external"] },
                    "model_id": { "type": "string" },
                    "runtime_backend": { "type": "string", "enum": ["auto", "cuda13", "cuda12", "vulkan", "metal", "cpu"] },
                    "external_url": { "type": "string" },
                    "external_model": { "type": "string" },
                    "semantic_review": { "type": "boolean", "description": "Explicit opt-in for measured new images. Requires an already running local vision assistant. Never starts or downloads a model." },
                    "openrouter_model": { "type": "string" }
                }), &[]),
                call: |args| send(Method::PUT, "/assistant/settings".into(), args.clone()),
            },
            Tool {
                name: "assistant_download",
                description: "Download the llama.cpp runtime and optionally a dedicated VLM model (such as qwen35-4b-uncensored) in the background.",
                schema: || object(json!({
                    "backend": { "type": "string" },
                    "model_id": { "type": "string" }
                }), &[]),
                call: |args| post("/assistant/download".into(), args.clone()),
            },
            Tool {
                name: "assistant_stop",
                description: "Stop the running assistant llama-server process to free GPU VRAM (and cancel any active assistant download).",
                schema: nothing,
                call: |_| post("/assistant/stop".into(), json!({})),
            },
            Tool {
                name: "assistant_work_history",
                description: "Read a library work's local conversation. Append only a completed question and answer, or clear on explicit request. Both changes require the revision returned by read.",
                schema: || object(json!({
                    "work_id": { "type": "string" },
                    "action": { "type": "string", "enum": ["read", "append", "clear"] },
                    "revision": { "type": "integer", "minimum": 0 },
                    "question": { "type": "string" }, "answer": { "type": "string" }
                }), &["work_id", "action"]),
                call: |args| post("/assistant/history".into(), args.clone()),
            },
            Tool {
                name: "assistant_action",
                description: "Run a quick prompt/vision assistant action: improve (rewrite/enrich prompt in English), translate (any language to English prompt), describe (image-to-prompt for work_id), or tags (comma-separated visual tags for work_id).",
                schema: || object(json!({
                    "action": { "type": "string", "enum": ["improve", "translate", "describe", "tags"] },
                    "text": { "type": "string" },
                    "work_id": { "type": "string" },
                    "style_hint": { "type": "string" }
                }), &["action"]),
                call: |args| post("/assistant/action".into(), args.clone()),
            },
            Tool {
                name: "voice_status",
                description: "Voice prompt dictation status: microphone devices, active recording state, the selected TinyASR pack, every pack with its size and installed state, the models folder, free disk space and the running download (pack, phase, bytes, speed, paused, error).",
                schema: nothing,
                call: |_| get("/voice/status".into()),
            },
            Tool {
                name: "voice_install",
                description: "Download a TinyASR voice pack (pack from voice_status, default the selected one) and Silero VAD from Hugging Face into models/voice, with size and SHA-256 checked and a pause kept for resume. Answers installing; refused with offline, disk_space or voice_download_busy.",
                schema: || object(json!({ "pack": { "type": "string", "description": "voice pack id from voice_status (for example en-ru-uk)" } }), &[]),
                call: |args| {
                    let body = match args.get("pack") {
                        Some(_) => json!({ "pack": text(args, "pack")? }),
                        None => json!({}),
                    };
                    post("/voice/install".into(), body)
                },
            },
            Tool {
                name: "voice_pause",
                description: "Pause the running TinyASR voice pack download; what came is kept and voice_install with the same pack resumes it.",
                schema: nothing,
                call: |_| post("/voice/pause".into(), json!({})),
            },
            Tool {
                name: "voice_select",
                description: "Choose the TinyASR voice pack for prompt dictation (id from voice_status); saved in models/active.json as voice_pack.",
                schema: || id_only("pack", "voice pack id from voice_status"),
                call: |args| post("/voice/select".into(), json!({ "pack": text(args, "pack")? })),
            },
            Tool {
                name: "voice_remove",
                description: "Move an installed TinyASR voice pack to the system recycle bin; Silero VAD goes too when no pack is left. Refused with voice_download_busy while a download runs.",
                schema: || id_only("pack", "voice pack id from voice_status"),
                call: |args| post("/voice/remove".into(), json!({ "pack": text(args, "pack")? })),
            },
        ]);
        all
    })
}

// ---------------------------------------------------------------- annotations

/// MCP tool annotations, from what each tool does.
pub(crate) fn annotations(name: &str) -> Value {
    const READS: &[&str] = &[
        "_get",
        "_status",
        "_list",
        "_catalog",
        "_files",
        "_capabilities",
        "_system",
        "_frame",
        "_waveform",
        "_avatar",
        "_models",
        "_voices",
    ];
    // a verb that changes something outweighs a noun that reads
    const CHANGES: &[&str] = &[
        "import",
        "delete",
        "create",
        "update",
        "cancel",
        "select",
        "download",
        "apply",
        "add",
        "set",
        "assign",
        "analyze",
        "render",
        "remix",
        "retranslate",
        "align",
        "patch",
        "put",
        "rename",
        "save",
        "hide",
        "keep",
        "reorder",
        "regen",
        "enable",
        "resume",
        "export",
        "open",
        "reveal",
        "shorten",
        "pin",
        "refresh",
        "unload",
        "mark",
        "restore",
        "recheck",
        "finish",
    ];
    // reads whose names the rules above miss
    const READ_NAMES: &[&str] = &[
        "image_plan",
        "control_plan",
        "grid_plan",
        "grid_image",
        "input_image",
        "cloud_estimates",
        "cloud_quote",
        "vision_status",
        "vision_preview",
        "vision_erase",
        "document_media",
        "work_image",
        "work_prompt_groups_similar",
        "works_similar",
        "works_duplicates_list",
        "job_preview",
        "studio_wait",
        "proxy_test",
        "openrouter_verify",
        "ui_screenshot",
        "ui_read_page",
        "ui_console",
        "studio_health",
        "job_events",
        "agent_status",
        "windows_watch",
        "catalog_sources",
        "catalog_search",
        "catalog_entry",
        "catalog_keys",
        "catalog_peek",
        "asset_image",
        "asset_updates",
        "prompt_history",
        "style_image",
        "styles_export",
        "pose_import",
        "pose_export",
        "pose_render",
        "prompt_compose",
        "prompt_variants",
        "prompt_random",
        "prompt_examples",
    ];
    // writes over what was stored, so the earlier content is gone: a client asks first
    const OVERWRITES: &[&str] = &["openrouter_set_key", "journal_clear", "window_command_drop", "jobs_clear", "voice_remove", "detector_preset_create", "detector_presets_rollback", "pipeline_update", "plugin_uninstall"];
    let changes = CHANGES.iter().any(|verb| name.split('_').any(|word| word == *verb));
    let read_only =
        READ_NAMES.contains(&name) || !changes && READS.iter().any(|part| name.ends_with(part) || name.contains(&format!("{part}_")));
    let destructive = name.ends_with("_delete")
        || name.ends_with("_cancel")
        || name.contains("_cancel_")
        || name.ends_with("_delete_key")
        || OVERWRITES.contains(&name);
    // what reaches the internet: OpenRouter and every download
    let open_world = name.starts_with("openrouter_") && !matches!(name, "openrouter_status" | "openrouter_delete_key")
        || matches!(name, "models_download" | "proxy_test" | "catalog_search" | "catalog_entry" | "catalog_key_set" | "catalog_peek" | "catalog_install" | "families_install" | "families_refresh" | "asset_updates" | "first_run_download" | "first_run_download_set" | "voice_install" | "minipaint_install");
    let title = name.replace('_', " ");
    let idempotent = read_only || name.ends_with("_set") || name.contains("_select");
    json!({ "title": title, "readOnlyHint": read_only, "destructiveHint": destructive, "idempotentHint": idempotent, "openWorldHint": open_world })
}

// ---------------------------------------------------------------- arguments

/// A required text argument, or a message saying which is missing.
pub(super) fn text(args: &Value, name: &str) -> Result<String, String> {
    args.get(name)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| format!("'{name}' is required"))
}

/// A path segment, escaped.
pub(crate) fn segment(value: &str) -> String {
    value
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
                (byte as char).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect()
}

/// The arguments without the ones that went into the path.
pub(super) fn body_without(args: &Value, taken: &[&str]) -> Value {
    let mut body = args.as_object().cloned().unwrap_or_default();
    for name in taken {
        body.remove(*name);
    }
    Value::Object(body)
}

pub(super) fn object(properties: Value, required: &[&str]) -> Value {
    json!({ "type": "object", "properties": properties, "required": required })
}

pub(super) fn id_only(name: &str, what: &str) -> Value {
    object(json!({ name: { "type": "string", "description": what } }), &[name])
}

pub(super) fn nothing() -> Value {
    json!({ "type": "object", "additionalProperties": false })
}

/// The project a tool acts on.
pub(super) fn pid() -> Value {
    json!({ "type": "string", "description": "project id (projects_list, project_create)" })
}

/// A query string of the arguments given, in this order.
pub(super) fn query(pairs: &[(&str, Option<String>)]) -> String {
    let given: Vec<String> = pairs
        .iter()
        .filter_map(|(name, value)| value.as_ref().map(|value| format!("{name}={}", segment(value))))
        .collect();
    if given.is_empty() {
        String::new()
    } else {
        format!("?{}", given.join("&"))
    }
}

/// An argument as a query value: text as it is, a number, or a switch as 1 or 0.
pub(super) fn given(args: &Value, name: &str) -> Option<String> {
    match args.get(name)? {
        Value::String(text) => Some(text.clone()),
        Value::Bool(on) => Some((if *on { "1" } else { "0" }).into()),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

pub(super) fn ids(what: &str) -> Value {
    json!({ "type": "array", "items": { "type": "string" }, "description": what })
}

/// A resource by its uri: its type and its text.
pub(crate) fn resource(uri: &str) -> Option<(&'static str, String)> {
    match uri {
        SKILL_URI => Some(("text/markdown", skill().to_string())),
        _ => uri
            .strip_prefix(guides::GUIDE_URI)
            .and_then(guides::guide)
            .map(|text| ("text/plain", text)),
    }
}

