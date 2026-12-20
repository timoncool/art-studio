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
| `setup` | the download manifest, downloads in parts with SHA-256 (manifest components and loose files of the sites alike), install records, neighbours' models, cleanup | built; the manifest is the engine builds and every file of the catalogue of families |
| `families` | the catalogue of model families and engine builds as data (`docs/components/1/components.json`, signed): its checks, the copy in use and its refresh from the network, the sets, the parts of a model, what is on disk and missing, the quantization for the card, compatibility in three states | built |
| `platform` | atomic files, processes and their group, libraries, paths, credentials | built |
| `i18n` | server messages in the six languages (Fluent) | built |
| `engines` | the engine registry, the owner of the loaded model (`Engines`), the card arbiter, hardware report, presets, the stored selection | built on the test engine; the real engine is stage 2 |
| `models` | the models the program can run, as cards: a family of the catalogue with the quantization on disk (else the one for the card) and a file for each slot, and the engines' own sets | built |
| `catalog` | the model sites (Civitai, Hugging Face): search and a model's page normalised for the window, the sites' keys, politeness per host, a file's first bytes and a page's pictures | built |
| `assets` | the model files a person added that are not manifest components (LoRAs first; checkpoints, VAEs, upscalers, embeddings in the same shape): the folder rule, sidecars, pictures kept locally, the safetensors header, the scan of the folders, deletion to the bin | built; the window's screens are not |
| `prompts` | the words of a prompt: the syntax (choices, weights, picks, wildcards, variables, comments), the wildcards a person keeps, the styles that wrap a prompt with their covers, the ways a prompt can be written, ready prompts | built; the window's screens are not |
| `create` | a recipe, its check against the manifest, the task and its units, the run of one unit, preview frames | built |
| `library` | works: the image file, its sidecar, the SQLite index, thumbnails, lineage, the trash | built: add, get, list, image, thumbnail, trash, rebuild |
| `edit` | operations on a picture: enlarge, extend, redraw a region (cut, redraw, stitch by the mask) | refine and upscale go through `create`; the canvas is stage 5 |
| `vision` | helper models: selection of an object, background, depth and pose, detectors, classifier, captions | later |
| `training` | datasets, captions, the LoRA trainer as a child program | later |
| `pipelines` | scenarios and batches over the same queue | later |
| `plugins`, `open-api` | plugins and the description of the API | later |

### Dependencies between subsystems

```
app (HTTP, MCP)  ->  create, edit, library, models, engines, jobs, setup, catalog, assets, families, prompts
prompts          ->  assets (the bin only), platform; it does not know create: the style preview is queued by app
create           ->  prompts (the text of each picture)
catalog          ->  families (the names of a base), platform (credentials), dub-llm (the proxy route)
assets           ->  catalog (the normalised types), families (a base's family, LoRA markers), setup (the file hash), platform
create, edit     ->  engines (host, arbiter), models, library, assets, jobs
library          ->  platform
models           ->  families, engines (registry), setup, platform
families         ->  setup (the manifest's record types, the download agent), engines (the stored selection), platform
engines          ->  art-engine-api, adapters (only in registry.rs), platform
jobs             ->  platform
setup            ->  families (the files of the catalogue as manifest records), platform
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
model is chosen by its pictures. It also picks one file of a page (`pick`), reads the first bytes of a file at its
download address (`prefix`) and fetches a page's pictures (`picture`); the download of the file is the
downloader's, and the installed files are `assets` (below).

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
  download; the safetensors header is read for one file by `GET /catalog/peek`.
- **Installed.** A card, a version and a file of an answer carry `installed`: the id of the asset with the same
  SHA-256 (a card the site listed no hashes with is found by the page the asset came from). The route marks them
  from `assets`; `catalog` itself does not know the assets.

Routes: `GET /catalog/sources`, `GET /catalog/search`, `GET /catalog/entry`, `GET /catalog/keys`,
`PUT|DELETE /catalog/keys/{source}`, `GET /catalog/peek`, `POST /catalog/install`; tools `catalog_sources`,
`catalog_search`, `catalog_entry`, `catalog_keys`, `catalog_key_set`, `catalog_key_delete`, `catalog_peek`,
`catalog_install`. A failure answers `{error, detail, details}`: the code, the words in the window's language and
the fields it acts on (`retry_after_seconds`, `url` of a gated repository).

## The catalogue of families

[The source tables and component-only release procedure](../distribution/components-src/README.md)
are separate from the application release. The publisher requires the builder; it never silently re-signs the old document.

`docs/components/1/components.json` is one versioned document (decision 89): the families (the ids are the
engine's recipes), every downloadable file once (`id`, the address at a revision, exact size, SHA-256, where it
lies under the data folder), the quantizations of each model, its slots (required, "one of", fetched by default,
the encoder's kind and width) with the files that fit each, defaults, licence, access, the sets the program
offers, and each engine's releases (`engines.<id>.releases`, newest first: the version, the protocol of the
adapter, the builds by `platform` and `accelerator`, the runtimes they need). It is signed with the updater key
(`components.json.sig`, `tauri signer sign`, by `scripts/publish-components.ps1`). The build embeds both
(`families/store.rs`); a newer one is fetched with its `.sig` from the site (`DEFAULT_URLS`: the site, then the
repository's main branch) or from the address of the setting `families_url`, at start and every six hours, and by
`POST /families/refresh`.

For clients still on 0.0.1, use the **legacy** signed catalogue (sequence 6). Newer
catalogues contain roles such as `detector` that this reader rejects. Send
`POST /engine/select` with the following JSON to the running local instance, then
`POST /families/refresh`:

```json
{"key":"families_url","value":"https://raw.githubusercontent.com/timoncool/art-studio/75c2a06a5c2558eb18429393da00532abef1c012/docs/components/1/components.json"}
```

On upgrading to 1.0.0, set `families_url` back to `"default"` and refresh.
This is an explicit compatibility channel, not an automatic fallback or a reason to
replace the default channel on a current installation.

```
window / agent
  GET  /families                  families::overview(document, card memory, file lengths and kept hashes, what the engines run)
  POST /families/install          families::pick -> files_of -> read_outdated (with update) -> plan -> Downloads::start(ids of the manifest)
  POST /families/refresh          families::refresh -> Store::refresh -> doc::parse -> Store::take
readers
  setup::manifest()               one record per file of the document (families::current().downloads)
  models::cards / resolve         a family the engine offers + the quantization on disk, else the one picked
  catalog::families               the names the sites use for a base
  assets::describe, scan          the family a site states, else of a LoRA's tensors (markers), else of a base (aliases)
```

- **A document is trusted only with the program's signature and after `doc::parse`.** A signature that is
  missing, not read, of another key or of other bytes refuses it (`unsigned`, `signature_mismatch`), as does a
  `product` other than `art-studio` (`other_product`). An engine build or runtime is an archive under
  `models/engine/<build>/` or `models/<name>-runtime/` with its marker beside it, an `https` address, a size and a
  SHA-256; a release names a protocol, and one the adapter does not speak is passed over, as is a build for a
  kind of computing this program does not know.
- **A model file** decides where weights are written, so it must have an
  `https` address with a commit or a release in its path (a branch is not a revision), a size above zero, a
  SHA-256 of 64 hex digits and a destination `models/<image|lora|vae|upscaler|embedding|aux>/<name>.<gguf|
  safetensors|onnx>` with no step up; ids and destinations are unique; a schema this build does not read is
  refused. A refused document is said in the log with its code (`schema_version`, `file_unpinned`,
  `bad_destination`, ...) and the one in use stays, in memory and in `data/components/1/components.json` with
  its `.sig`.
- **A higher `sequence` replaces the one in use**, the same one is "same", a lower one is left aside. A kept
  document that is not newer than the shipped one is not used: a new build is not shadowed by an old fetch.
- **A refresh uninstalls nothing.** A model runs on the file at its place whatever the document pins now
  (`models::of_listed` asks whether a file is there); a file whose length is an earlier pin's is `outdated`, one of
  an unknown length `unrecognised`. A file of a pinned length is told by its SHA-256 once it was read whole
  (`setup::kept_sha256`, the install record beside the file; `/setup/download` reads an unread one before it
  decides, `/families/install` with `update` reads the ones it would replace), so the same length with another hash is `unrecognised` too. `Store::take` carries the earlier pin of a file into `replaces` itself. An
  outdated file is replaced only with `update: true`, through the recycle bin, and it goes there only once the
  download is sure to start (`Downloads::start_after`: its ids are known, nothing else downloads, the disk has
  the space).
- **Names.** The document names a model and a quantization (`Qwen3-VL-4B Q4_K_M`); what kind of part a file is
  (text encoder, decoder, projector) is said in the window's language (`families::title`), in the download
  manifest and in every answer.
- **A document in use is leaked.** The manifest's records are `&'static` and outlive any lock, so a document
  that comes into use (at start, or a refresh with a higher revision) lives to the end of the process.
- **The quantization for a card is a pure function** of the document, the card's memory in bytes (0: no card)
  and the files on disk (`families::pick`): the one on disk, else the largest that stays on the card with its
  encoder, else the largest that fits when the encoder leaves first, else the smallest. The memory is an estimate
  from the lengths of the files plus the family's `work_bytes`, against the card's memory minus 2 GiB.
- **"Works" is what the engines say** (`families::Runs`, filled from the engines' manifests in
  `app/families_api.rs`): a family the document lists and no engine offers "installs, but will not run", as does
  a file of a family the program has no recipe for; a multi-part GGUF and a file that is not GGUF or safetensors
  are "not supported" and their install is refused.
- **Without the network** (setting `offline=on`) no refresh is asked, `/families/install` is refused, and
  `/setup/download` refuses a file of the catalogue.

## Installing from the catalogue and the assets

```
window / agent
  GET  /catalog/peek              catalog.pick -> catalog.prefix (one Range request) -> assets::peek
  POST /catalog/install           catalog.picks -> families::file_compat -> assets.place -> Downloads::start_files (a download job)
    download thread               setup::fetch_files: the machinery of the components
      FileHooks::bearer           the site's key, only for the site's own host
      FileHooks::renewed          the file's address asked from its page again after 403 or 410 (`link_expired`)
      FileHooks::fetched          assets.finish_install: the sidecar, then the pictures through catalog.picture
  GET  /assets/{id}/updates       catalog.entry -> Entry::updates: the versions marked against the file on disk
  GET  /assets, /assets/{id}      assets.list / get (a look through the folders first)
  POST /tasks {recipe.loras}      create::prepare -> assets.get -> Request.loras
```

- **One downloader.** A file of a site goes through the same code as a manifest component: `setup::fetch_files`
  plans its files and hands them to `fetch_planned`, which `fetch_components` uses too (claims, the connection
  budget, Range chunks with their resume manifest, waiting on 429/5xx, size and SHA-256, publishing by rename).
  `FileSpec` stays the pinned manifest file with `'static` strings; `LooseFile` is its owned twin (what the site
  did not state is `None`), and both convert into the borrowed `Wanted` the machinery takes. `Downloads` runs
  either as the same job: `start(ids)` for components, `start_files(label, files)` for loose files. The files of
  a loose job are kept in `models/.setup-download.json` beside the job, so "continue" (`POST /setup/download`
  with the job's ids) resumes it after a pause or a restart; a key is never written there, it is asked again
  when the download starts.
- **Several files, one job.** `files: [...]` of one version start as one job; the answer carries the sum of the
  bytes and the free space, and names the files without a stated size (`unsized`). Before the first byte the sum
  is checked against the free space: `disk_space` with `details.need_bytes` and `details.free_bytes`.
- **A link that expires.** A signed address of a site answers 403 or 410 when it runs out. For a loose file that
  is `link_expired`: `Downloads` asks the owner for the address again (`FileHooks::renewed` reads the page), keeps
  it with the job and runs the same files once more; the `.part` and its chunk manifest are keyed by the
  destination, so only the chunks that had not come are fetched. At most five renewals per job; after them the
  job fails as `link_expired`. When the site gives no other address, the 403 is the server's refusal of the file
  (a key is missing, the repository is gated) and the job fails as `http_status`, not as an expired link.
- **Marks.** `Entry::updates` reads a model's versions against the installed files: the anchor is the newest
  version one of whose files is here (by SHA-256); the card is `installed`, `outdated` (a newer version of the
  same base, named in `update`) or `newer_other_base`. An update is never a version of another base, and an
  install puts the new file beside the old one: nothing is replaced silently.
- **Unverified files.** A file the site stated no size or no SHA-256 for is refused before anything is sent
  (`unverified_file`, with what is missing) unless the request says `accept_unverified: true`; then what was
  stated is still checked and the SHA-256 is computed after the download and recorded with `verified: false`.
- **The folder rule.** `models/<kind>/<family or "other">/<file name>`, the kind's folder being `lora`,
  `checkpoint`, `vae`, `upscaler`, `embedding` or `other`. A name another file holds gets `-2`, `-3` before the
  extension; a file whose stated hash is an asset's is "installed already" and nothing is downloaded.
- **An asset** is a model file under one of those folders, known by the first 32 hex digits of its SHA-256. The
  hash of a file put there by hand is computed once and kept by (path, length, modification time) in
  `models/.assets.json`; such a file is taken only when its length is the same in two scans in a row, so one
  that is still being copied is neither hashed nor listed (`pending` of a scan names it). A file the studio
  installed is known at once from its sidecar.
- **Sidecars.** Ours is `<file name>.art.json` beside the file: the site and the ids the page names the file
  with (entry, version, the file's name), the page, SHA-256, bytes, kind and the site's word for it, the site's
  base and our family, trigger words, the licence as the site stated it, name, description, when it was
  installed, and whether the hash was the site's. When ours is absent, `<stem>.metadata.json` (ComfyUI LoRA
  Manager), `<stem>.cm-info.json` (Stability Matrix) and `<stem>.civitai.info` (Civitai Helper) are read, in that
  order; they are never written, moved or deleted.
- **Pictures** are kept by content: `models/.previews/<id>/cover.<ext>`, `ex-<n>.<ext>` and `examples.json` with
  each example's prompt and parameters and the pictures that did not come. They are fetched after the file
  through the catalogue's client (the same politeness per host); a picture that fails is written into
  `examples.json` (`failed`) and shown among the asset's `problems`, the install does not fail. A picture
  another manager left beside a file (`<stem>.preview.png`, `<stem>.png`, also jpg, jpeg, webp) is its cover
  when no cover was kept.
- **The header.** `assets/safetensors.rs` reads 8 bytes of length and the JSON header, never the weights: from
  the file on disk, and from the first bytes of a download, which the transport stops reading as soon as the
  header is whole. `__metadata__` gives `ss_base_model_version` (else `modelspec.architecture`),
  `ss_network_module`, `ss_tag_frequency` (the folders summed, most frequent first) and `modelspec.*`.
- **Trigger words** come from the site, another manager's sidecar and the header's most frequent training tags,
  in that order, each once whatever its case, each marked `site`, `sidecar` or `header`.
- **Family.** Our sidecar's, else the family of the base a foreign sidecar names in Civitai's words, else the
  folder under the kind's folder when it is a family id; none otherwise. The header's base is shown as `base`
  but names no family: trainers write it in their own words.
- **Deletion** goes to the system's recycle bin (`trash`, as works do) with our sidecar and the pictures, through
  the `Bin` trait a test replaces. When the bin refuses, nothing is deleted another way.

Routes: `GET /assets?kind=&family=&text=`, `GET /assets/{id}`, `GET /assets/{id}/cover`,
`GET /assets/{id}/examples/{n}` (`size=thumb|full`), `DELETE /assets/{id}`, `POST /assets/scan`; tools
`assets_list`, `asset_get`, `asset_image`, `asset_delete`, `assets_scan`.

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
- **LoRAs** are in a recipe as `loras: [{asset, weight}]`: the asset's id, never a path, and a weight from -4 to
  4 (0.75 when absent). `prepare` finds each file and passes them as `Request.loras`. It refuses with
  `lora_not_installed` (no such asset: a recipe repeated after its LoRA was deleted is never run without it, and a
  LoRA deleted while the picture waited fails the unit the same way), `lora_unsupported` (the family's `caps.lora`
  is false: the engine contract's refusal under its own code) and `lora_wrong_family` (the LoRA's family is known
  and is not the model's; the details carry both). A LoRA whose family nothing names is let through, and the
  plan's answer (`loras[].family_known: false`) says so.
- **The text of a picture.** Before the first unit is queued, `submit` asks `prompts` for the text of every picture
  (its seed, or the n-th way of the prompt when `variants` is `all`), with the recipe's `styles` put around the
  prompt and the negative prompt; every refusal (syntax, a wildcard, a style, a model that takes no negative
  prompt) is raised there, so nothing is queued. The unit's recipe holds the text that ran in `prompt` and
  `negative`, and what was typed (comments out) in `template`; a recipe that has a `template` is final and is not
  written again, so a kept recipe repeats the picture. The grammar is decision 29 of `DECISIONS.md`.
- A **task** is one press of the button; it becomes one **unit** per picture so the queue can stop between
  pictures, reorder and resume. Units of a task share its id. The worker reads the head of the queue again after
  every unit, and a picture made from another one (refine, fill, edit, upscale) is put ahead of the pictures
  that wait in turn: a change to the picture in hand never stands behind a batch.
- Every unit is a persistent job: its `job.json` is written before it is queued (a unit that cannot be recorded is
  not queued) and says what became of it; the task's `batch.json` lists the units and keeps their states as a
  copy, which the queue updates as units end. After a restart the units that were queued or running are
  `interrupted`; a unit whose work was saved before its record said `done` is `done`. `continue` queues only the
  interrupted ones, `retry` only the failed ones, `discard` ends the interrupted as cancelled. A removed job
  (taken out of the queue to be restored) lives in memory only.
- The queue says what it does: a job's stage is named from the first moment (`preparing`, `waiting_card`,
  `starting_engine`, `loading`, `encoding`, `sampling`, `decoding`, `saving`), `eta_s` comes from the measured
  step time of the run, and a watchdog stops a running job that said nothing for `stall_seconds` as
  `engine_stalled`. Every change of the queue is one `{"changed": "queue"}` event on the global channel.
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
    <kind>/<family>/         the assets: lora, checkpoint, vae, upscaler, embedding, other; <file>.art.json beside
    .previews/<id>/          an asset's cover, examples and examples.json
    .assets.json             the hashes of the assets by path, length and time
    .setup-download.json     the download job, and the files of a job that is not manifest components
  data/
    components/1/            components.json and .sig as fetched, when newer than the shipped one; earlier.json
    components/editor/       the miniPaint editor installed on demand: minipaint/4.16.0/ with index.html, dist/, images/
    works/<yyyy-mm-dd>/      <n>-<slug>.png and <n>-<slug>.json: a work and its sidecar
    library.db               the index; rebuilt from the sidecars when lost
    prompts/wildcards/       <name>.txt, one value per line, folders for names with /
    prompts/styles.json      the person's styles and the liked ones (the 18 shipped styles are in the program)
    prompts/covers/          <style id>.<png|webp|jpg> and <style id>.json (the model and subject it was rendered with)
    cache/thumbs/            thumbnails
    projects/<pid>/          project.json, the records of its jobs
    tasks/<task>/            batch.json: the prepared recipe, the units and their states
      <index>/job.json       the record of one unit: state, stage, error, resumes, the result (its work)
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

The studio serves `/mcp` and `/api/openapi.json` in process. The registry maps tools to the HTTP router;
`every_route_is_a_tool` checks route coverage and lists exceptions in `NOT_TOOLS`. The assistant dispatcher
advertises the subset permitted by `Caller::Assistant`. Its schema parity test compares each allowed
definition with the external registry before adapting it to the model context.

Run `node scripts/check-agent-coverage.mjs` against a running studio to compare external MCP and HTTP
discovery. Add `--catalog` to query both community sites, compare cards and examples with the window API,
and check actual thumbnail responses. The optional live test depends on third-party entries and network
access; it does not install weights, submit generation jobs or call an LLM.

The `ui_*` tools drive the open window over the bridge (`/mcp/window`); every change an agent makes is
written to the activity journal. The guide an agent reads is `docs/mcp-skill.md`.
