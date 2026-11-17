//! The first run as tools: what this computer is and the least model for it, the run mode, the downloads the first
//! run starts, how the run is left, and what leaves the computer with the consents the person gave.

use serde_json::json;

use super::{get, nothing, object, post, segment, text, Tool};

pub(super) fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "first_run_status",
            description: "This computer as the first run sees it: the graphics card and its memory (gpu), the set offered for the card (recommended_set) and the least model to start with (minimum: its files, the engine builds, the quantization, how it fits the card and missing_bytes still to download; when a model that works here is on disk whole, models_ready is true, picture_family names it, files are its files and only its engine build and missing parts are owed), whether it runs here (verdict ready, slow or cannot) with the reason in words and the ways out of a computer that cannot run it (exits: cloud, look_around, check_again), the run mode (mode), the low-memory choice (low_memory), whether the first run was passed and how (passed, how), and every set with its marks (sets). The first run is passed when the least model is on disk or the person went on without it.",
            schema: nothing,
            call: |_| get("/first-run".into()),
        },
        Tool {
            name: "first_run_recheck",
            description: "Look at the graphics card and the driver again, as after a driver update, and answer as first_run_status. A driver this process loaded before stays loaded: restart the studio after installing one.",
            schema: nothing,
            call: |_| post("/first-run/recheck".into(), json!({})),
        },
        Tool {
            name: "first_run_set_mode",
            description: "Choose where pictures are made: local, cloud or mixed. Cloud and mixed leave the first run (how is the mode) and need a key in the settings: openrouter_set_key. Answers as first_run_status.",
            schema: || object(json!({ "mode": { "type": "string", "enum": ["local", "cloud", "mixed"] } }), &["mode"]),
            call: |args| post("/first-run/mode".into(), json!({ "mode": text(args, "mode")? })),
        },
        Tool {
            name: "first_run_set_low_memory",
            description: "Turn the low-memory choice on or off: the first model is then the smallest quantization, which keeps the most of it in the computer's memory. Answers as first_run_status.",
            schema: || object(json!({ "on": { "type": "boolean" } }), &["on"]),
            call: |args| match args.get("on").and_then(serde_json::Value::as_bool) {
                Some(on) => post("/first-run/low-memory".into(), json!({ "on": on })),
                None => Err("'on' is required: true or false".into()),
            },
        },
        Tool {
            name: "first_run_download",
            description: "Download the least model for this computer with the engine build it runs on (when a model that works here is on disk whole, that model's engine build and missing parts instead), as one download of the studio (answers as families_install: download, ids, bytes, free_bytes; studio_wait until download waits for it, models_cancel_download pauses it). With the low-memory choice on it is the smallest quantization. Refused with offline in the mode without the network, with cannot_run_here when this computer cannot run the least model (verdict cannot) and with disk_space when the disk is too full.",
            schema: nothing,
            call: |_| post("/first-run/start".into(), json!({})),
        },
        Tool {
            name: "first_run_download_set",
            description: "Download everything of the set offered for this card (recommended_set of first_run_status) as one download, as families_install does for a set. Refused with no_set when no set suits the card and with cannot_run_here when this computer cannot run its least model (verdict cannot).",
            schema: nothing,
            call: |_| post("/first-run/recommended-set".into(), json!({})),
        },
        Tool {
            name: "first_run_finish",
            description: "Leave the first run: the studio opens and the run is not shown again. how says why: installed (the least model is on disk), look_around (the person wants to see the studio first), cloud, mixed, own_models (models the person brought). Answers as first_run_status.",
            schema: || object(json!({ "how": { "type": "string", "enum": ["installed", "look_around", "cloud", "mixed", "own_models"] } }), &["how"]),
            call: |args| post("/first-run/finish".into(), json!({ "how": text(args, "how")? })),
        },
        Tool {
            name: "privacy_status",
            description: "What leaves the computer: each row (rows) says what is sent, where to, whether it is on now and how to turn it off; the consents the person gave with 'do not ask again' (consents: download, given or not); and why the studios' hub cannot be reached now (hub: {code, detail}, code offline or statistics_off; null when it can).",
            schema: nothing,
            call: |_| get("/privacy".into()),
        },
        Tool {
            name: "consent_set",
            description: "Give a consent (given true: the window stops asking that question) or take it back (given false: it is asked again). id is download. Answers as privacy_status.",
            schema: || object(json!({ "id": { "type": "string", "enum": ["download"] }, "given": { "type": "boolean" } }), &["id", "given"]),
            call: |args| match args.get("given").and_then(serde_json::Value::as_bool) {
                Some(given) => post(format!("/consents/{}", segment(&text(args, "id")?)), json!({ "given": given })),
                None => Err("'given' is required: true or false".into()),
            },
        },
    ]
}
