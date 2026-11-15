# Architecture

How Art Studio is put together and where a new piece goes. The rules a change must keep are in `AGENTS.md`; the
reasons behind a choice are in `DECISIONS.md`.

## Layout

```
art-studio/
  desktop/src-tauri/        the Tauri 2 shell; a build unit of its own, outside the workspace
  frontend/                 the window: React 19 + Vite + Tailwind 4, locales/{en,ru,zh,es,fr,pt}
  crates/
    art-server/             the one service crate: subsystems behind facades
    art-engine-api/         the engine contract: types and a trait, no engine dependencies
    art-engine-mock/        the test adapter: pictures from arithmetic, no model
    art-engine-testkit/     the contract tests every adapter passes
    art-engine-<name>/      a real engine: a new adapter crate, the program does not change
  trainer/                  the LoRA trainer: a program and a workspace of its own (not started)
  scripts/                  release builds, the icon, README tables
  docs/                     this file, DECISIONS, SOURCES, the MCP guide
```

One process: the shell starts the service on port 8798 inside itself and opens its window on
`http://127.0.0.1:8798/`. The same address serves the REST API, the event streams and MCP (`/mcp`).

## The service

`art-server` is one crate. A subsystem is `name.rs` (its facade) and `name/` (private modules). A neighbour
calls what the facade re-exports; opening a whole inner module for one caller is not done, the operation is
added to the owner's facade.

| Subsystem | Owns | State |
|---|---|---|
| `app` | state, router, HTTP adapters, MCP tools, the hub, diagnostics, the journal, the guard, settings | built |
| `jobs` | the queue: one worker, order, cooperative cancellation, events, `job.json` of resumable work | built |
| `setup` | the download manifest, downloads in parts with SHA-256, install records, neighbours' models, cleanup | built, the manifest is nearly empty |
| `platform` | atomic files, processes and their group, libraries, paths, credentials | built |
| `i18n` | server messages in the six languages (Fluent) | built |
| `engines` | the engine registry, the owner of the loaded model (`Engines`), the card arbiter, hardware report, presets, the stored selection | built on the test engine; the real engine is stage 2 |
| `models` | model sets the program can run: the catalogue of families, files on disk and what they are, cards with pictures | cards of the engines' own sets; the catalogue is stage 4 |
| `create` | a recipe, its check against the manifest, the task and its units, the run of one unit, preview frames | built |
| `library` | works: the image file, its sidecar, the SQLite index, thumbnails, lineage, the trash | built: add, get, list, image, thumbnail, trash, rebuild |
| `edit` | operations on a picture: enlarge, extend, redraw a region (cut, redraw, stitch by the mask) | refine and upscale go through `create`; the canvas is stage 5 |
| `vision` | helper models: selection of an object, background, depth and pose, detectors, classifier, captions | later |
| `training` | datasets, captions, the LoRA trainer as a child program | later |
| `pipelines` | scenarios and batches over the same queue | later |
| `plugins`, `open-api` | plugins and the description of the API | later |

### Dependencies between subsystems

```
app (HTTP, MCP)  ->  create, edit, library, models, engines, jobs, setup
create, edit     ->  engines (host, arbiter), models, library, jobs
library          ->  platform
models           ->  engines (registry), setup, platform
engines          ->  art-engine-api, adapters (only in registry.rs), platform
jobs, setup      ->  platform
```

Nothing below `app` calls an HTTP handler; a background run gets the paths and queues it needs, not `AppState`.
`engines::registry` is the only file that names an adapter crate.

### Routes, tools, the window

A capability is one operation of a subsystem with three faces: a route in `app/router.rs`, an MCP tool in
`app/tools/` and a control of the window. The route and the tool appear in the same commit; the test
`app/tools/tests.rs` reads the router and fails on a route without a tool or a tool without a route. The window
is one of the clients: it has no private API.

Long work is a job. A route that starts one answers its `job_id` at once; progress is the event stream
`/jobs/{job_id}/events` (`queued`, `running`, `progress`, `done`, `error`, `cancelled`), the latest preview frame
is `/jobs/{job_id}/preview`.

## Engines

The program knows an engine only as `art_engine_api::Engine`:

| Call | What it is |
|---|---|
| `describe()` | `EngineManifest`: id, version and pin, backends on this computer with the reason one is unavailable, and per model family its `Capabilities`, `Defaults`, `SizeRule` and `ParamSpec`s. Data: the window builds controls from it. |
| `probe(path)` | what a file is (family, role, quantization) by its header |
| `plan(set, request, budget)` | memory and time before anything is loaded: `Fits`, `WithOffload` or `DoesNotFit` |
| `load(set, budget)`, `unload()`, `loaded()` | the model in memory; reading `loaded` loads nothing |
| `run(request, cancel, sink)` | one picture; progress never goes back; previews go to the sink; two kinds of cancellation |

- `Capabilities::default()` can do nothing; a family names what it can. `validate(family, request)` refuses a
  request field the family cannot honour: refused, not ignored.
- A `Request` carries ready inputs (pixels, file paths) in normalised terms plus `raw`, the settings only that
  engine knows. An engine never reads the library, the catalogue or the settings and never downloads anything.
- `EngineError` has a stable code per variant; `GeometryRefused` carries the size that would be accepted, the
  window turns it into a button.
- `art-engine-testkit::check(engine, set, request)` is the contract: an intact manifest, a refusal without a
  model, an honest plan, monotonous progress, the same seed giving the same picture, cancellation before the
  start and during a step. Every adapter runs it in its own tests.

Inside the service:

- `engines::registry` lists the adapters explicitly and in a stable order. The test adapter is registered in
  debug builds and under `ART_STUDIO_MOCK_ENGINE=1`.
- `engines::Engines` holds the registered engines and is the one owner of the loaded model; the application
  state keeps one. It takes a model set and a request, asks the arbiter for a budget, unloads what is loaded
  when it is another set, loads, runs, and unloads after ten minutes without work. Only one run goes at a time:
  the engine's library has one progress callback and one context, so this is its rule as much as ours.
- `engines::arbiter` turns the card's memory into a `MemoryBudget`:
  `min(total - reserve, free + what the program itself frees - reserve)`, the reserve being 2 GiB (1.5 GiB for
  the screen and other programs, 0.5 GiB for the engine's peaks). What changes the picture (a smaller size,
  tiles of the decoder) is never applied silently: it comes back as an error with the alternative.
- A stop reaches the engine at once: a job's cancellation sets the run's `CancelFlag`, and an adapter whose
  library is stopped from another thread watches the flag (`CancelFlag::watch`).

Adapters: `art-engine-mock` (built), `art-engine-sdcpp` (stable-diffusion.cpp in the process through its C API,
stage 2), `art-engine-cloud` (providers through `vs-providers`, stage 8).

## Creating a picture

```
window / agent
  POST /tasks {recipe}            create::submit: check against the manifest, N units, each a job
    worker takes a unit           create::run_unit
      models::set(id)             the files of the model
      engines::host::run          arbiter -> load -> engine.run(request, cancel, sink)
        sink.progress             -> job events
        sink.preview              -> the job's latest preview frame
      library::add                image file + sidecar + index row, lineage to the source
    job done {work_id}
```

- A **recipe** is what a person asked for: the model set, the operation, the prompt, size, steps, seed (absent
  means a new one per picture), count, the inputs by reference (a work of the library or a file) and `raw`. It
  is stored with the work and is enough to repeat it.
- A **task** is one press of the button; it becomes one **unit** per picture so the queue can stop between
  pictures, reorder and resume. Units of a task share its id. The worker reads the head of the queue again after
  every unit, and a picture made from another one (refine, fill, edit, upscale) is put ahead of the pictures
  that wait in turn: a change to the picture in hand never stands behind a batch.
- A failed unit says why in the window's language and carries details beside the words: a stable code and what
  the window can offer instead (the size a model would take).
- The image file carries two text chunks before its pixels: `parameters` in A1111's layout, which Civitai,
  A1111 and Forge read a shared picture by, and `art-studio`, the recipe itself.
- The preview appears from coloured grain: the first frames an engine sends are noise, and the window draws the
  grain itself until the first frame arrives.

## Data on disk

The data folder is next to the executable (`portable.flag`) or `%LOCALAPPDATA%\Art Studio`; `ART_STUDIO_ROOT`
overrides it.

```
<root>/
  models/                    components and model files; active.json (the stored selection)
  data/
    works/<yyyy-mm-dd>/      <n>-<slug>.png and <n>-<slug>.json: a work and its sidecar
    library.db               the index; rebuilt from the sidecars when lost
    cache/thumbs/            thumbnails
    projects/<pid>/          project.json, the records of its jobs
  logs/  secrets/
```

- A **work** is an image file, its sidecar and an index row. The sidecar (`Work`) is the source of truth: id,
  time, size, the recipe, where and on what it was computed, the seed used, timings, the parent work and the
  kind of link. The same recipe is written into the image file. No path of this computer is stored in either.
- The index is SQLite (`rusqlite`, bundled). The database is copied before every migration. What a person marked
  (favourite, rating, tags, albums) lives in fields a rescan never rewrites.
- A work exists without a project. A **project** is `data/projects/<pid>/project.json`: canvas and layers,
  layout, history, boards; written atomically with revisions and authorship, 409 on a stale revision.
- Nothing is overwritten: every result is a new work.

## The window

`frontend/src`: `components/shell` (rail, top bar, status line), `components/settings`, `components/setup`
(first run, components), one folder per section (`create`, `edit`, `library`, `models`, ...), `lib` (the API
client, the MCP window bridge, stores), `locales`. Sections of the rail: home, create, edit, library, models,
training, scenarios, plugins; the queue at the bottom.

- Controls of a model are built from its manifest, not hard-coded per family.
- The pointer path (brush, pan, zoom, drag) never waits for the service; a command answers within 100 ms with a
  placeholder where the result will be.
- Tokens and the brand moments are described in `AGENTS.md`, "Interface text and look".

## MCP

`/mcp` is the studio itself: every tool calls the same route as a control of the window, through the router in
the process. `ui_*` tools drive the open window over the bridge (`/mcp/window`); every change an agent makes is
written to the activity journal. The guide an agent reads is `docs/mcp-skill.md`.
