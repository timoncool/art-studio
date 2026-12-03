//! Agent presence and activity journal policy shared by all tool entry points.

use super::*;

/// What a tool that changes something did, for the journal: the verb and the kind of thing (the window words them).
pub(super) const JOURNAL: &[(&str, &str, &str)] = &[
    ("engines_pin", "update", "engine"),
    ("engines_update", "download", "engine"),
    ("engines_rollback", "apply", "engine"),
    ("engines_folder_set", "update", "engine"),
    ("updates_install", "apply", "program"),
    ("models_download", "download", "model"),
    ("models_cancel_download", "cancel", "download"),
    ("models_remove", "delete", "model"),
    ("models_import", "import", "model"),
    ("settings_set", "update", "setting"),
    ("engine_preset_apply", "apply", "preset"),
    ("proxy_settings_set", "update", "proxy"),
    ("openrouter_set_key", "set", "key"),
    ("openrouter_delete_key", "delete", "key"),
    ("catalog_key_set", "set", "key"),
    ("catalog_key_delete", "delete", "key"),
    ("catalog_install", "download", "model"),
    ("families_install", "download", "model"),
    ("first_run_download", "download", "model"),
    ("first_run_download_set", "download", "model"),
    ("first_run_set_mode", "update", "setting"),
    ("first_run_set_low_memory", "update", "setting"),
    ("first_run_finish", "update", "setting"),
    ("consent_set", "update", "setting"),
    ("asset_delete", "delete", "model"),
    ("assets_scan", "update", "model"),
    ("job_cancel", "cancel", "job"),
    ("queue_cancel_all", "cancel", "job"),
    ("task_stop", "cancel", "job"),
    ("queue_pause", "update", "job"),
    ("queue_resume", "update", "job"),
    ("job_move", "update", "job"),
    ("task_move", "update", "job"),
    ("job_remove", "update", "job"),
    ("job_restore", "update", "job"),
    ("task_remove", "update", "job"),
    ("task_restore", "update", "job"),
    ("task_retry", "create", "image"),
    ("task_continue", "create", "image"),
    ("task_discard", "cancel", "job"),
    ("jobs_clear", "delete", "job"),
    ("queue_load", "create", "image"),
    ("task_repeat", "create", "image"),
    ("task_duplicate", "create", "image"),
    ("image_create", "create", "image"),
    ("region_edit", "create", "image"),
    ("control_map_create", "create", "image"),
    ("control_edit_create", "create", "image"),
    ("image_upscale", "create", "image"),
    ("image_detail_zones", "create", "image"),
    ("text_mask_render", "create", "image"),
    ("text_refine", "create", "image"),
    ("text_redraw", "create", "image"),
    ("work_delete", "delete", "image"),
    ("work_mark", "update", "image"),
    ("wildcard_put", "update", "wildcard"),
    ("wildcards_delete", "delete", "wildcard"),
    ("wildcards_import", "import", "wildcard"),
    ("style_create", "create", "style"),
    ("style_update", "update", "style"),
    ("style_delete", "delete", "style"),
    ("styles_import", "import", "style"),
    ("style_render_preview", "create", "image"),
    ("engine_unload", "unload", "model"),
    ("memory_calibrate", "update", "model"),
    ("studio_language_set", "update", "setting"),
    ("diagnostics_report", "create", "file"),
    ("project_create", "create", "project"),
    ("project_update", "update", "project"),
    ("project_rename", "update", "project"),
    ("project_pin", "update", "project"),
    ("project_delete", "delete", "project"),
    ("project_restore", "update", "project"),
    ("project_duplicate", "create", "project"),
    ("project_import", "create", "project"),
    ("project_export", "create", "file"),
    ("document_open", "open", "project"),
    ("document_save", "update", "project"),
    ("document_checkout", "update", "project"),
    ("document_export", "create", "file"),
    ("project_board_create", "create", "board"),
    ("project_board_update", "update", "board"),
    ("project_board_delete", "delete", "board"),
];

/// The name a journal line gives what a tool changed: a name the agent passed, else the project's name, else the id it
/// named. Taken before the call, while a project about to be deleted still has its name.
pub(super) fn journal_target(args: &Value) -> String {
    const NAMED: &[&str] = &["name", "new_name", "title", "prompt", "model"];
    const IDS: &[&str] = &["id", "key", "provider", "path", "pid", "project_id", "job_id", "fetch_id"];
    let text = |key: &&str| {
        args.get(*key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
    };
    let project = || {
        ["pid", "project_id"]
            .iter()
            .find_map(text)
            .and_then(|pid| crate::app::journal::project_name(&pid))
    };
    NAMED
        .iter()
        .find_map(text)
        .or_else(project)
        .or_else(|| IDS.iter().find_map(text))
        .unwrap_or_default()
        .chars()
        .take(80)
        .collect()
}

/// What a journal line names for a tool. A tool that sets or deletes a key names its provider and never an argument:
/// the arguments of such a tool carry the secret itself.
pub(super) fn journal_subject(tool: &str, args: &Value) -> String {
    let secret = JOURNAL.iter().any(|(name, _, kind)| *name == tool && *kind == "key");
    if !secret {
        return journal_target(args);
    }
    args.get("provider")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .or_else(|| tool.split('_').next())
        .unwrap_or_default()
        .chars()
        .take(80)
        .collect()
}

/// Journals a tool's change once it succeeded; work an agent still waits for (`done: false`) is journaled when it is
/// asked for again and answers whole, and a call that found its finished work (`reused`) changed nothing.
pub(super) fn journal_call(name: &str, target: &str, answer: Option<&Value>) {
    let Some((_, verb, kind)) = JOURNAL.iter().find(|(tool, _, _)| *tool == name) else {
        return;
    };
    if answer.is_some_and(|a| a.get("done") == Some(&Value::Bool(false)) || a.get("reused") == Some(&Value::Bool(true))) {
        return;
    }
    let result_id = match name {
        "control_map_create" => Some("/input/id"),
        "control_edit_create" => Some("/id"),
        _ => None,
    };
    let target = if let Some(pointer) = result_id {
        let Some(id) = answer.and_then(|value| value.pointer(pointer)).and_then(Value::as_str) else {
            return;
        };
        id
    } else {
        target
    };
    crate::app::journal::agent_change(verb, kind, target);
}

// ---------------------------------------------------------------- origin and agent

pub(super) struct Agent {
    /// When an agent last called the server, and what it called.
    last_call: Mutex<Option<(std::time::Instant, String)>>,
    calls: AtomicU64,
    /// The name the agent gave when it connected (its clientInfo), shown beside what it says.
    name: Mutex<Option<String>>,
}

pub(super) fn agent() -> &'static Agent {
    static AGENT: OnceLock<Agent> = OnceLock::new();
    AGENT.get_or_init(|| Agent {
        last_call: Mutex::new(None),
        calls: AtomicU64::new(0),
        name: Mutex::new(None),
    })
}

/// An agent that called within this long still counts as connected.
pub(super) const AGENT_PRESENT: Duration = Duration::from_secs(600);

pub(crate) fn seen(what: &str) {
    *agent().last_call.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some((std::time::Instant::now(), what.to_string()));
    agent().calls.fetch_add(1, Ordering::Relaxed);
}

pub(crate) fn agent_present() -> bool {
    agent()
        .last_call
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .as_ref()
        .is_some_and(|(at, _)| at.elapsed() < AGENT_PRESENT)
}

/// Reports agent presence and registered document tools without recording an agent call.
pub async fn status() -> Json<Value> {
    let last = agent().last_call.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
    Json(json!({
        "agent_connected": agent_present(),
        "agent_last_call": last.as_ref().map(|(_, what)| what.clone()),
        "agent_seconds_ago": last.as_ref().map(|(at, _)| at.elapsed().as_secs()),
        "agent_calls": agent().calls.load(Ordering::Relaxed),
        "agent_name": agent().name.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone(),
        "window_open": window::windows_open() > 0,
        "document_tools": super::tools().iter()
            .map(|tool| tool.name)
            .filter(|name| name.starts_with("document_"))
            .collect::<Vec<_>>(),
    }))
}

pub(crate) fn name_agent(name: &str) {
    *agent().name.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(name.chars().take(60).collect());
}
