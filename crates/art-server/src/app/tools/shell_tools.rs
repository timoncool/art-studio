//! The shell's tools: the mode without the network, where the program was started from, updates, the engines of the
//! settings, crash codes, the statistics preview and the check of this machine.

use axum::http::Method;
use serde_json::{json, Value};

use super::{get, nothing, object, post, send, text, Tool};

pub(super) fn tools() -> Vec<Tool> {
    vec![
        // ---------------------------------------------------------------- the network
        Tool {
            name: "network_status",
            description: "The mode without the network and the speed limit of downloads (settings offline and download_limit_kbps), and the report of what is missing: every file the program needs that is not on the disk, by component, with its paths and the bytes left, so a person can bring them by hand. In the mode nothing at all is asked of the network: the sites, the updater and the hub stay silent, and a tool that needs the network is refused with offline.",
            schema: nothing,
            call: |_| get("/network".into()),
        },
        Tool {
            name: "launch_get",
            description: "Where the program was started from: place is normal, temp (a folder the system clears) or archive (opened from inside a zip), with the path. A program that is not in a normal place stops at start and explains it.",
            schema: nothing,
            call: |_| get("/launch".into()),
        },
        // ---------------------------------------------------------------- updates
        Tool {
            name: "updates_status",
            description: "Updates as the window shows them: the running version, the program's update the shell found (version, notes, whether it installs in place, postponed), the engines' updates (component, reason, bytes to download, postponed), the version whose news are still to be shown once (whats_new) and where an installation stands.",
            schema: nothing,
            call: |_| get("/updates".into()),
        },
        Tool {
            name: "updates_check",
            description: "Ask the shell's updater for a newer version of the program now; the answer is in updates_status. Refused with offline in the mode without the network, and with no_shell when the service runs without the desktop shell.",
            schema: nothing,
            call: |_| post("/updates/check".into(), json!({})),
        },
        Tool {
            name: "updates_install",
            description: "Install the program's update that updates_status shows, through the shell: the installer is checked against the studio's signature before it starts, and the studio restarts. Ask the person first.",
            schema: nothing,
            call: |_| post("/updates/install".into(), json!({})),
        },
        Tool {
            name: "updates_postpone",
            description: "Put an update off for a week: id is program for the program's own update or a component id from the engines' offers.",
            schema: || object(json!({ "id": { "type": "string", "description": "program, or the component id of an engine update" } }), &["id"]),
            call: |args| post("/updates/postpone".into(), json!({ "id": text(args, "id")? })),
        },
        Tool {
            name: "updates_seen",
            description: "The person has seen the news of the running version: whats_new is not shown again.",
            schema: nothing,
            call: |_| post("/updates/seen".into(), json!({})),
        },
        // ---------------------------------------------------------------- engines
        Tool {
            name: "engines_components_get",
            description: "The Engines section of the settings: each engine with its author, publisher, licence and link, its version and pin, and for each build (CUDA, Vulkan...) whether this computer supports it and why not in words, the component with its SHA-256 and address, whether it is installed, held back from updates or has an update, the earlier build an update kept (previous_commit), and the folder of the person's own. Also the table of engine revisions this program version takes (compat) and the processor against the floor of AVX2, FMA, F16C and BMI2 (cpu).",
            schema: nothing,
            call: |_| get("/engines/components".into()),
        },
        Tool {
            name: "engines_pin",
            description: "Hold an engine build where it is (held true: no update of it is offered or applied) or let updates come again (held false). id is the component id from engines_components_get.",
            schema: || object(json!({ "id": { "type": "string" }, "held": { "type": "boolean" } }), &["id", "held"]),
            call: |args| post("/engines/pin".into(), json!({ "id": text(args, "id")?, "held": args.get("held").and_then(Value::as_bool).ok_or("'held' is required")? })),
        },
        Tool {
            name: "engines_update",
            description: "Download the engine build of this release by its component id; the build on the disk is kept to go back to. Refused with held for a held build, engine_incompatible for a revision the program is not written for, and offline in the mode without the network. The download is a download of the studio: studio_wait until download.",
            schema: || object(json!({ "id": { "type": "string" } }), &["id"]),
            call: |args| post("/engines/components/update".into(), json!({ "id": text(args, "id")? })),
        },
        Tool {
            name: "engines_rollback",
            description: "Go back to the engine build an update kept: staged now, done at the next start of the studio (the library is in use until then) and the build is then held. Refused with no_earlier_build when none is kept and engine_incompatible when the program does not know its revision.",
            schema: || object(json!({ "id": { "type": "string" } }), &["id"]),
            call: |args| post("/engines/rollback".into(), json!({ "id": text(args, "id")? })),
        },
        Tool {
            name: "engines_folder_set",
            description: "Point an engine at a folder of the person's own that holds its library (engine sdcpp, backend cuda12, vulkan, cpu...), or back at the downloaded builds with folder null; used from the next start. A folder without the library is refused with the reason.",
            schema: || object(json!({ "engine": { "type": "string" }, "backend": { "type": "string", "enum": ["cuda13", "cuda12", "vulkan", "metal", "cpu"] }, "folder": { "type": ["string", "null"], "description": "an absolute path, or null to use the downloaded builds" } }), &["engine"]),
            call: |args| send(Method::PUT, "/engines/folder".into(), json!({ "engine": text(args, "engine")?, "backend": args.get("backend").cloned().unwrap_or(Value::Null), "folder": args.get("folder").cloned().unwrap_or(Value::Null) })),
        },
        // ---------------------------------------------------------------- the editor
        Tool {
            name: "minipaint_status",
            description: "The full-screen miniPaint editor as a downloadable component: installed, version, bytes on disk and the relative paths still missing (missing).",
            schema: nothing,
            call: |_| get("/editor/status".into()),
        },
        Tool {
            name: "minipaint_install",
            description: "Install the full-screen miniPaint editor: download its pinned files from GitHub (or take them from a local cache) with exact size and SHA-256 checked, keeping files already installed. Idempotent. Refused with offline in the mode without the network when the local cache lacks the files. GET /editor/files/{path} serves the installed files to its iframe.",
            schema: nothing,
            call: |_| post("/editor/install".into(), json!({})),
        },
        // ---------------------------------------------------------------- crash codes and the machine
        Tool {
            name: "diagnostics_crash_get",
            description: "Whether the run before this one ended in a crash: its time, exception code and module, what the code means in words with what to do (0xC0000135 a library of the system is missing, 0xC000001D a build for another processor, 0xC0000005 memory), and the whole table of codes.",
            schema: nothing,
            call: |_| get("/diagnostics/crash".into()),
        },
        Tool {
            name: "hub_outgoing_get",
            description: "The anonymous statistics report of today as it would leave now, and whether this build adds the new fields (work in megapixel-steps, memory of the card, class of RAM, where the work ran) to it: report is null when nothing is recorded or the statistics are off. This is the text of \"What is sent\".",
            schema: nothing,
            call: |_| get("/hub/outgoing".into()),
        },
        Tool {
            name: "machine_check_start",
            description: "Check this machine: a short run of every model that can run here (the nearest legal size to 512 x 512, at most four steps), timing the load, the steps, the decoding and the peak memory. It is a job of its own (kind benchmark): studio_wait for it. Nothing is added to the library. One at a time.",
            schema: nothing,
            call: |_| post("/machine/check".into(), json!({})),
        },
        Tool {
            name: "machine_check_get",
            description: "The report of the last check of this machine, as numbers and as text to copy into a discussion; null when none was made. running says whether a check is going now.",
            schema: nothing,
            call: |_| get("/machine/check".into()),
        },
    ]
}
