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
| `catalog` | the model sites (Civitai, Hugging Face): search and a model's page normalised for the window, the sites' keys, politeness per host | search, pages and keys built; installing and the LoRA library are next |
| `create` | a recipe, its check against the manifest, the task and its units, the run of one unit, preview frames | built |
| `library` | works: the image file, its sidecar, the SQLite index, thumbnails, lineage, the trash | built: add, get, list, image, thumbnail, trash, rebuild |
| `edit` | operations on a picture: enlarge, extend, redraw a region (cut, redraw, stitch by the mask) | refine and upscale go through `create`; the canvas is stage 5 |
| `vision` | helper models: selection of an object, background, depth and pose, detectors, classifier, captions | later |
| `training` | datasets, captions, the LoRA trainer as a child program | later |
| `pipelines` | scenarios and batches over the same queue | later |
| `plugins`, `open-api` | plugins and the description of the API | later |

### Dependencies between subsystems

```
app (HTTP, MCP)  ->  create, edit, library, models, engines, jobs, setup, catalog
catalog          ->  platform (credentials), dub-llm (the proxy route)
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

Adapters: `art-engine-mock` (the test engine), `art-engine-sdcpp` (stable-diffusion.cpp in the process),
`art-engine-cloud` (providers through `vs-providers`, stage 8).

### stable-diffusion.cpp (`art-engine-sdcpp`)

- The engine's shared library is loaded with `libloading` from a runtime folder under the root
  (`models/engine/sd-cuda12`; the CUDA runtime beside it in `models/cuda12-runtime`). `describe` loads nothing:
  a backend whose library is not on the disk is reported unavailable with `engine_library_missing`.
- The adapter speaks the opaque C API: an option object per purpose, values set by key, a result read through
  accessors, a thread-local last error. `library.rs` holds the function table and the `Options` wrapper, where a
  setter that fails is an error naming the key. The library's commit must be one of `PINS`.
- A family is one of the engine's recipes (`recipes/*.json`, copied from `examples/server/recipes`): its slots
  (which files it needs, which are required, which groups need one of), its defaults and its size step.
  `CHECKED` in `recipes.rs` lists the families run through the adapter on a real card and the operations seen
  working; only those are described to the program.
- `load` fills the slots from the set's parts (a part names its slot, or its role names the only slot of that
  role), passes the card's budget as `max_vram` and names no placement, so the engine's own fitting of weights
  to the card stays on. `run` makes one picture: progress comes from the context's generation events
  (`preparing`, `conditioning`, `sampling`, `vae_decode`, `upscaling`), the first run after a load reports
  `Loading` because weights are read when first needed, previews come from the process-wide preview callback
  (`tae` when the set has a preview decoder, else `proj`), and a stop is told to the library from the thread
  that asks for it. A picture made from another one stretches the schedule to `steps / strength`, because the
  engine keeps only `steps * strength` last steps of it.
- The record the engine returns with a picture (`sdcpp.generation/v1`, what it resolved the request to) is kept
  in the work's settings under `resolved`, without the request's words and with paths cut down to file names.

Inside the service a model is a line of the catalogue (`models.rs`): the engine, the family, the files under
the root by role and the downloads they come from. A card whose files or whose engine library are not on the
disk says `not_installed` and lists its downloads; the window starts them from the card.

## The catalogue of the sites

`catalog` searches the model sites and reads a model's page for the window: lists with a cover and examples, so a
model is chosen by its pictures. Installing a file and the local LoRA library are the next parts.

```
catalog.rs          Catalog: sources(), search(source, query), entry(source, id, adult), keys; the normalised
                    types (Card, Entry, Version, FileRef, Example, Media, Licence, Access); CatalogError
catalog/source.rs   trait Source { spec, search, entry, check_key } and registry(): one line per site
catalog/civitai.rs  Civitai's public REST API (civitai.com/api/v1)
catalog/hf.rs       the Hugging Face Hub API (huggingface.co/api/models)
catalog/families.rs how each site names a base -> the program's family (the engine's recipe ids)
catalog/net.rs      one client (dub-llm's builder, so the proxy applies), politeness per host, the transport trait
catalog/text.rs     HTML and Markdown to plain text, quantization from a file name
```

- A site's JSON is parsed into structures private to its adapter and mapped to the normalised types; nothing of
  it leaves the file. A new site is one more `Source` and one more line of `registry()`.
- `Spec` says what a site can answer: its sort orders, whether it knows a period, whether one search may name
  several families, whether the "18+" switch changes its answers. A query outside it is refused with a code
  (`unsupported_sort`, `unsupported_filter`, `bad_query`) before anything is sent; nothing is replaced silently.
- **Families.** `families.rs` maps Civitai's `baseModel` values and the original Hugging Face repository of each
  family (the target of `base_model:` tags) to the program's family ids. A base without a family is kept with
  `family: null`; the window says "no recipe for this family in the program". Hugging Face searches a family by
  `base_model:adapter:<repo>` (LoRA), `base_model:quantized:<repo>` (checkpoints: the GGUF quantizations the engine
  runs) or `base_model:<repo>`, most downloaded first. The Hub has no "or" between filters, so one search there
  names one family.
- **Adult content.** Civitai gets `nsfw=true` (the model list) and `nsfw=X` (the examples) only while the window's
  "18+" switch is on; without it the request is as the API answers by default, and "open on the site" leads to
  `civitai.red` while it is on. Nothing is filtered on our side. `adult_level` is normalised to 0 none,
  1 suggestive, 2 mature, 3 explicit, 4 extreme: Civitai's levels are bits (1 PG, 2 PG-13, 4 R, 8 X, 16 XXX,
  32 blocked) and a model's level is the union of its pictures', so the highest bit set is the level. Hugging
  Face marks adult repositories only with the tag `not-for-all-audiences`, which becomes 3.
- **Politeness.** After HTTP 429 nothing is sent to that host until the moment `Retry-After` names (60 s when it
  names none); a call in that time answers `rate_limited` with the seconds left at once. Requests to one host keep
  200 ms between them. A request that did not get through, or a 5xx, is `unreachable`: never "not found" and
  never an empty page.
- **Keys.** The Civitai API key and the Hugging Face token are optional, kept like the OpenRouter key
  (`platform::credentials`: the secrets folder, `CIVITAI_API_KEY` and `HF_TOKEN` win over it). A key is checked by
  its site with one authorised call (`/api/v1/me`, `/api/whoami-v2`) before it is stored, goes only to its own host
  as `Authorization: Bearer`, never into a URL, and is never answered back.
- **A model's page.** Civitai: the model, `requireAuth` of the newest version (`/model-versions/mini`: the
  `needs_key` of its files; other versions say none until asked) and the examples with prompts and parameters
  posted with that version (`/images?withMeta=true`) after the creator's own pictures. Hugging Face: the
  repository with file sizes and SHA-256 (`?blobs=true`), its card text (`README.md`, not read for a gated
  repository, which says `gated` instead), the widget's pictures with their prompts and the other pictures of the
  repository; file addresses are pinned to the revision. Sizes and hashes come from the sites' metadata without a
  download; the safetensors header read by a range request (`FileRef.safetensors_header`) is the next part.

Routes: `GET /catalog/sources`, `GET /catalog/search`, `GET /catalog/entry`, `GET /catalog/keys`,
`PUT|DELETE /catalog/keys/{source}`; tools `catalog_sources`, `catalog_search`, `catalog_entry`, `catalog_keys`,
`catalog_key_set`, `catalog_key_delete`. A failure answers `{error, detail, details}`: the code, the words in the
window's language and the fields it acts on (`retry_after_seconds`, `url` of a gated repository).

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
