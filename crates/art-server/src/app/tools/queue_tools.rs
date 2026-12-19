//! The queue as tools: pause, stop, order, remove and restore, and what is done with a task.

use serde_json::{json, Value};

use super::{get, id_only, nothing, object, post, segment, text, Tool};

fn place() -> Value {
    json!({
        "to": { "type": "string", "enum": ["top", "up", "down", "position"], "description": "top runs next, up and down move one place, position goes to the place `position`" },
        "position": { "type": "integer", "minimum": 0, "description": "with to position: how many waiting jobs go before it; 0 runs next (not the `position` of a job's snapshot, which also counts the job that runs)" },
    })
}

/// The place an order names: a word, or a number for `position`.
fn place_body(args: &Value) -> Result<Value, String> {
    match text(args, "to")?.as_str() {
        "position" => {
            let position = args.get("position").and_then(Value::as_u64).ok_or("'position' is required for to position")?;
            Ok(json!({ "to": position }))
        }
        word => Ok(json!({ "to": word })),
    }
}

pub(super) fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "queue_status",
            description: "The queue as a whole: paused or not, the job that runs, whether it is being stopped (cancelling), how many jobs wait and how many were taken out and can be restored.",
            schema: nothing,
            call: |_| get("/queue".into()),
        },
        Tool {
            name: "queue_pause",
            description: "Pause the queue: the picture being made is finished and no new one is taken. Jobs can still be added, they wait. queue_resume goes on.",
            schema: nothing,
            call: |_| post("/queue/pause".into(), json!({})),
        },
        Tool {
            name: "queue_resume",
            description: "Take the queue off pause: the jobs that wait run in their order.",
            schema: nothing,
            call: |_| post("/queue/resume".into(), json!({})),
        },
        Tool {
            name: "queue_cancel_all",
            description: "Cancel everything: each waiting job is cancelled at once, the picture being made is told to stop at its next step (it shows cancelling until the engine has stopped). Refused when nothing waits or runs. What was made stays in the library.",
            schema: nothing,
            call: |_| post("/queue/cancel".into(), json!({})),
        },
        Tool {
            name: "queue_save",
            description: "Save the tasks that wait in the queue to a file to run later: each task's recipe with its seeds. The queue is not changed. Refused when no task waits or when the file already exists (nothing is overwritten). A task that was partly made is saved whole.",
            schema: || id_only("path", "full path of the new file on this computer"),
            call: |args| post("/queue/save".into(), json!({ "path": text(args, "path")? })),
        },
        Tool {
            name: "queue_load",
            description: "Queue the tasks of a file queue_save wrote, each as a new task with its saved recipe and seeds. Answers queued (the new tasks, as image_create does) and refused (index in the file, code, detail) for a task the studio cannot make now, for example a model that is gone.",
            schema: || id_only("path", "full path of the queue file"),
            call: |args| post("/queue/load".into(), json!({ "path": text(args, "path")? })),
        },
        Tool {
            name: "jobs_clear",
            description: "Empty the history of the queue. what=done clears only successful tasks and their successful jobs plus standalone successes; what=finished (default) removes the finished jobs and tasks whose units are all done, failed or cancelled; what=errors removes failed, cancelled, interrupted and unreadable tasks plus failed jobs; what=all removes every task that is not running or waiting plus all terminal jobs. Waiting and running tasks stay and works stay in the library.",
            schema: || object(json!({
                "what": { "type": "string", "enum": ["done", "finished", "errors", "all"], "description": "done, finished (default), errors or all" },
            }), &[]),
            call: |args| {
                let fields = args.as_object().ok_or("jobs_clear: expected an object")?;
                if fields.keys().any(|key| key != "what") {
                    return Err("jobs_clear: expected only what".into());
                }
                if let Some(value) = fields.get("what") {
                    if !matches!(value.as_str(), Some("done" | "finished" | "errors" | "all")) {
                        return Err("what: expected done, finished, errors or all".into());
                    }
                }
                post("/jobs/clear".into(), args.clone())
            },
        },
        Tool {
            name: "job_move",
            description: "Move a waiting job: to the top (it runs next), one place up or down, or to a position among the waiting jobs. Refused for a job that does not wait.",
            schema: || {
                let mut properties = place();
                properties["job_id"] = json!({ "type": "string", "description": "job id" });
                object(properties, &["job_id", "to"])
            },
            call: |args| post(format!("/jobs/{}/move", segment(&text(args, "job_id")?)), place_body(args)?),
        },
        Tool {
            name: "job_remove",
            description: "Take a waiting job out of the queue without cancelling it: it stays in jobs_list as removed and job_restore puts it back where it stood. Lasts until the studio restarts.",
            schema: || id_only("job_id", "job id"),
            call: |args| post(format!("/jobs/{}/remove", segment(&text(args, "job_id")?)), json!({})),
        },
        Tool {
            name: "job_restore",
            description: "Put a removed job back in the queue where it stood.",
            schema: || id_only("job_id", "job id"),
            call: |args| post(format!("/jobs/{}/restore", segment(&text(args, "job_id")?)), json!({})),
        },
        Tool {
            name: "tasks_list",
            description: "The tasks of the queue, newest first: each with its status (running, queued, removed, interrupted, failed, cancelled, done), its counts, the seconds left of the current pass (eta_s, absent until two steps were measured), its recipe and its units (index, seed, seeds, job_id, status, stage, pct, work, works, error). A task a restart interrupted shows interrupted: task_continue finishes it. A task whose record cannot be read shows broken (code task_record_broken): only task_discard acts on it.",
            schema: nothing,
            call: |_| get("/tasks".into()),
        },
        Tool {
            name: "task_get",
            description: "One task as tasks_list shows it.",
            schema: || id_only("id", "task id image_create returned"),
            call: |args| get(format!("/tasks/{}", segment(&text(args, "id")?))),
        },
        Tool {
            name: "task_stop",
            description: "Stop a task. when after_current lets the current pass finish and cancels the rest (what was made is kept); when now also tells the current pass to stop at its next step (the unit shows cancelling until the engine has stopped). If still stuck after now, restart_runtime with the running job_id terminates only that active runtime child.",
            schema: || {
                object(
                    json!({ "id": { "type": "string", "description": "task id" }, "when": { "type": "string", "enum": ["after_current", "now", "restart_runtime"] }, "job_id": { "type": "string", "description": "Required for restart_runtime: the current running unit job_id." } }),
                    &["id", "when"],
                )
            },
            call: |args| {
                let mut body = json!({ "when": text(args, "when")? });
                if body["when"] == "restart_runtime" {
                    body["job_id"] = json!(text(args, "job_id")?);
                }
                post(format!("/tasks/{}/stop", segment(&text(args, "id")?)), body)
            },
        },
        Tool {
            name: "task_move",
            description: "Move the waiting pictures of a task together: to the top, one place up or down, or to a position among the waiting jobs.",
            schema: || {
                let mut properties = place();
                properties["id"] = json!({ "type": "string", "description": "task id" });
                object(properties, &["id", "to"])
            },
            call: |args| post(format!("/tasks/{}/move", segment(&text(args, "id")?)), place_body(args)?),
        },
        Tool {
            name: "task_remove",
            description: "Take the waiting pictures of a task out of the queue without cancelling them; task_restore puts them back where they stood.",
            schema: || id_only("id", "task id"),
            call: |args| post(format!("/tasks/{}/remove", segment(&text(args, "id")?)), json!({})),
        },
        Tool {
            name: "task_restore",
            description: "Put the removed pictures of a task back in the queue where they stood.",
            schema: || id_only("id", "task id"),
            call: |args| post(format!("/tasks/{}/restore", segment(&text(args, "id")?)), json!({})),
        },
        Tool {
            name: "task_repeat",
            description: "Make a task again exactly: a new task with the same recipe and the same seeds, so the same pictures. Works for a finished, failed or cancelled task. Answers the new task as image_create does.",
            schema: || id_only("id", "task id"),
            call: |args| post(format!("/tasks/{}/repeat", segment(&text(args, "id")?)), json!({})),
        },
        Tool {
            name: "task_duplicate",
            description: "Make a new task from a task's recipe with changes: patch is a JSON merge patch of the recipe (the recipe as tasks_list shows it), a null removes a field - a null seed asks for new seeds. Answers the new task as image_create does.",
            schema: || {
                object(
                    json!({
                        "id": { "type": "string", "description": "task id" },
                        "patch": {
                            "type": "object",
                            "description": "An empty patch keeps the recipe unchanged. To expand and style new text, set template and negative_template to null. Set negative to the original Avoid text (negative_template from work_get, if present), not the effective negative. If the original Avoid is known to be empty, set negative to null to remove it. Set seed to null for new seeds.",
                            "examples": [
                                { "prompt": "a {red|blue} kite", "negative": r"{\{blur\}|grain}", "template": null, "negative_template": null, "seed": null },
                                { "prompt": "a {red|blue} kite", "negative": null, "template": null, "negative_template": null, "seed": null }
                            ]
                        }
                    }),
                    &["id", "patch"],
                )
            },
            call: |args| post(format!("/tasks/{}/duplicate", segment(&text(args, "id")?)), json!({ "patch": args.get("patch").cloned().unwrap_or(Value::Null) })),
        },
        Tool {
            name: "task_retry",
            description: "Queue again only the pictures of a task that failed, with their own seeds; the pictures that were made are not made again. Refused when none failed.",
            schema: || id_only("id", "task id"),
            call: |args| post(format!("/tasks/{}/retry", segment(&text(args, "id")?)), json!({})),
        },
        Tool {
            name: "task_continue",
            description: "After a restart: queue the interrupted pictures of a task again. The pictures that were made are not made again. Refused when none was interrupted.",
            schema: || id_only("id", "task id"),
            call: |args| post(format!("/tasks/{}/continue", segment(&text(args, "id")?)), json!({})),
        },
        Tool {
            name: "task_discard",
            description: "After a restart: give up the interrupted pictures of a task; they end as cancelled and are not made. A broken task (its record cannot be read) is removed.",
            schema: || id_only("id", "task id"),
            call: |args| post(format!("/tasks/{}/discard", segment(&text(args, "id")?)), json!({})),
        },
    ]
}
