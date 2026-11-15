# Driving Art Studio

Art Studio is a desktop studio for creating and editing images on this computer. Its MCP server is the studio
itself: every tool calls the same route as a control of its window, so an agent can do what a person can.

Address: `http://127.0.0.1:8798/mcp` while the studio runs (`ART_STUDIO_PORT` changes the port).

## Ground rules

- Start with `studio_status`: what runs, what waits, whether the required components are installed.
- Long work is a job. A tool that starts one answers its `job_id`; wait with `studio_wait`, do not poll.
- Look ids up (`models_status`, `jobs_list`); do not guess them.
- Files on this computer are passed by path.
- Keys are never shown. A key is set with its own tool and only after its service accepted it.
- Every change an agent makes is written into the activity journal the person reads (`journal_get`).
- The microphone is the person's: no tool turns it on.

## Tools by area

- The studio: `studio_status`, `studio_wait`, `studio_system`, `studio_paths`, `studio_health`,
  `studio_timings`, `studio_language_set`, `studio_batch` (several tools in one call).
- Pictures: `image_models` (what can make them), `image_plan` (check a picture before making it),
  `image_create` (queue it), `job_preview` (the frame of one being made), `input_add` and `input_image` (a mask
  or a start picture that is not a work).
- The library: `works_list`, `work_get` (a work's recipe repeats it), `work_image`, `work_mark` (like or
  dislike), `work_delete`.
- Models on the sites (Civitai, Hugging Face): `catalog_sources` (what each site can answer), `catalog_search`
  (cards with a cover, base and the studio's family, adult level, access), `catalog_entry` (a model's page:
  description, licence, versions with files, sizes and hashes, examples with prompts), `catalog_keys`,
  `catalog_key_set`, `catalog_key_delete` (a site's key, checked by the site before it is stored).
- Engines: `engines_status`, `engine_unload`.
- Jobs: `jobs_list`, `job_get`, `job_cancel`, `job_events`.
- Components: `models_status`, `models_download`, `models_cancel_download`, `models_remove`, `models_import`,
  `models_import_pick`, `models_folder_open`.
- Settings: `settings_get`, `settings_set`, `engine_presets_get`, `engine_preset_apply`.
- Network: `proxy_settings_get`, `proxy_settings_set`, `proxy_test`.
- OpenRouter: `openrouter_status`, `openrouter_set_key`, `openrouter_delete_key`, `openrouter_verify`.
- Diagnostics: `diagnostics_get`, `diagnostics_report`, `diagnostics_report_reveal`, `diagnostics_logs_reveal`.
- The journal: `journal_get`, `journal_note`, `journal_clear`, `journal_delete`.
- Dialogs on the person's screen: `folder_pick`.
- This connection and the windows: `agent_status`, `windows_watch`, `window_focus`, `window_command_drop`.
- The window, in front of the person (`ui_*`): `ui_screenshot`, `ui_read_page`, `ui_click`, `ui_type`,
  `ui_select`, `ui_press_key`, `ui_scroll`, `ui_navigate`, `ui_open_settings`, `ui_open_help`, `ui_notify`,
  `ui_console`. They need the window open; every other tool works without it.

## Making a picture

1. `image_models`: choose a model that can run here; its `caps`, `defaults` and `size` say what a recipe may ask.
   A model with `unavailable.code` `not_installed` is not on the disk yet: its `components` are the ids to pass
   to `models_download` (a job; `studio_wait`), after which it can run. Downloads are large: say the size
   (`models_status`) to the person before starting one they did not ask for.
2. `image_plan` with the recipe: it answers the defaults it filled and whether the picture fits the memory. A
   refused size comes with the size the model takes instead.
3. `image_create`: one job per picture. `studio_wait` with a `job_id`; the finished job's result names its work.
4. `work_image` to see it. To change it, `image_create` again with `source_work` and an operation: `refine`
   redraws it by `strength`, `fill` redraws what a mask covers (`mask_input` from `input_add`), `extend` adds new
   edges (`extend_left` and the other sides, in pixels), `upscale` enlarges it. Every result is a new work;
   nothing is overwritten, and what a mask does not cover stays as it was, bit for bit.

## Working in the window

Read before acting: `ui_read_page` lists every visible control with a ref; pass the ref to `ui_click`, `ui_type`
or `ui_select`. `ui_screenshot` shows what the person sees. A control an agent uses is highlighted for them.
