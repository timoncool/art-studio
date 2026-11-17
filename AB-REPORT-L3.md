# AB report L3: installing from the catalogue, the assets, LoRAs in a recipe

Paths are relative to the repository root; `src/` means `crates/art-server/src/`.

## Requirements

| # | Requirement | What was built (`file:line`) | Proof (actual result) |
|---|---|---|---|
| A1 | One downloader: catalogue files through the same machinery; `FileSpec` generalised by an owned twin; `Downloads::start_files(label, files)`; same job, pause, resume, restart | `src/setup.rs:59` `LooseFile` (the owned twin), `:85` `Wanted` (the borrowed form both convert into), `:1804` `fetch_files`, `:1878` `fetch_planned` (the body cut out of `fetch_components`, used by both), `:1641` `publish` on `Wanted`; `src/app/downloads.rs:194` `start_files`, `:172` `start` (resumes a stopped files job by its ids), `:68` files persisted beside the job, `:72` `FileHooks` | `setup::tests::a_file_outside_the_manifest_goes_through_the_same_download_and_checks`, `app::downloads::tests::files_outside_the_manifest_are_a_job_like_any_other_and_resume_by_their_ids` (restart: state file with a running files job -> `Interrupted` -> `start(ids)` completes it): passed |
| A1 | A file without a stated size or hash is refused before download unless `accept_unverified: true`; then the SHA-256 is computed and recorded | `src/app/assets_api.rs:113` `plan` (`unverified_file`, `details.missing`), `src/setup.rs:1641` `publish` (compares only what was stated, answers the hash), `src/assets.rs:382` (`verified: false` in the sidecar) | `setup::tests::a_file_the_site_stated_nothing_about_is_hashed_after_the_download`, `setup::tests::a_loose_file_that_is_not_what_the_site_stated_is_not_published`; route test below (409 `unverified_file`, then accepted, `verified: false`): passed |
| A2 | Subsystem `assets`: folder rule and name clashes | `src/assets/layout.rs:54` `dest_rel`, `src/assets.rs:370` `place` | `assets::tests::assets_lie_by_kind_and_family_and_a_taken_name_gets_a_number`: passed |
| A2 | Sidecar `<file name>.art.json`; foreign sidecars read only | `src/assets/sidecar.rs:68` `write`, `:173` `foreign` (`.metadata.json`, `.cm-info.json`, `.civitai.info`) | `assets::tests::our_sidecar_comes_back_as_it_was_written`, `assets::tests::the_sidecars_of_other_managers_are_read_and_never_written` (fixtures `crates/art-server/tests/fixtures/assets/*`): passed |
| A2 | Cover and examples kept locally; a failed picture does not fail the install | `src/assets/previews.rs:75` `store`, `:118` `thumb`; fetched through `Catalog::picture` (`src/catalog.rs:539`, the politeness layer) by `src/app/assets_api.rs` `Installer::fetched` | `assets::tests::an_install_writes_the_sidecar_and_keeps_the_pictures_that_came`: passed |
| A2 | Id = first 32 hex of SHA-256; hash cached by (path, length, mtime); a growing file is not an asset | `src/assets/scan.rs:119` `sweep` | `assets::tests::a_file_put_by_hand_is_an_asset_once_it_stopped_growing_and_is_hashed_once`: passed |
| A2 | safetensors header without the weights, locally and by one Range request; triggers from three places, marked | `src/assets/safetensors.rs:30,35,50,113`; `src/catalog/net.rs:31` `Span`, `:203` `get_span`; `src/catalog.rs:523` `prefix`; `src/assets.rs:99` `merge_triggers`, `:126` `peek` | `assets::tests::the_header_of_a_safetensors_file_is_read_without_its_weights`, `assets::tests::trigger_words_come_from_the_site_the_sidecar_and_the_header_each_once`; route test asserts exactly one span `(0, MOST_HEADER + 7)`: passed |
| A2 | Deletion to the bin with the sidecar and the previews, through an interface tests fake | `src/assets.rs:78` `Bin`, `:432` `delete` (`trash::delete_all` behind `SystemBin`) | `assets::tests::a_deleted_asset_goes_to_the_bin_with_its_sidecar_and_pictures` (also: a refusing bin deletes nothing): passed |
| A3 | Recipe LoRAs: `loras: [{asset, weight}]`, default 0.75, range -4..4, `Request.loras`; `lora_not_installed`, `lora_wrong_family` (both families in details), `lora_unsupported` (mapped from the contract's `validate`); unknown family allowed and marked in the plan; stored recipe keeps ids and weights; a missing LoRA is refused | `src/create/recipe.rs:124` `LoraRef`, `:262` `loras_of`, `:288` `prepare_for`, `:379` (a LoRA deleted while queued); `src/create.rs:32` errors, `:153` `Planned.loras`; six `create-lora-*` Fluent keys | `create::recipe::tests::a_lora_of_a_recipe_becomes_its_file_or_is_refused_by_code` (the mock family with `caps.lora` switched on in the test for the accepted paths); route test: `/tasks/plan` answers 400 `lora_unsupported`, 404 `lora_not_installed`, also after the asset was deleted: passed |
| A4 | Routes and tools, one tool per route, journal entries | `src/app/router.rs:68-74`; `src/app/assets_api.rs:181` install, `:207` peek, `:249` list, `:264` get, `:290` cover, `:299` example, `:309` delete, `:322` scan; tools `src/app/tools/art_tools.rs:261` `catalog_peek`, `:281` `catalog_install`, `:308` `assets_list`, `:323` `asset_get`, `:329` `asset_image`, `:352` `asset_delete`, `:358` `assets_scan`; journal `src/app/tools/activity.rs:18-20` | `app::tools::tests::every_route_is_a_tool`, `every_tool_is_in_the_skill`, `every_journaled_tool_exists_and_changes_something`, `the_window_has_words_for_every_journaled_change`: passed; `app::assets_api::tests::a_file_of_the_catalogue_is_peeked_installed_shown_used_and_deleted` drives every new route through the router: passed |
| A4 | `Card`, `Version`, `FileRef` gain `installed` by SHA-256 | `src/catalog.rs:298,304,313` `mark_installed`, trait `Installed`; `src/assets.rs:360` `installed`; marked in `src/app/catalog_api.rs` `search` and `entry` | route test (entry: card, version, file marked, the other file not; search: card marked; unmarked after deletion): passed |
| A4 | `image_create` / `image_plan` take LoRAs | `src/app/tools/art_tools.rs:36` (`loras` property and pass-through) | `every_route_is_a_tool` passed; the recipe path through `/tasks/plan` in the route test |
| DoD 1 | No second download path | catalogue files only through `Downloads::start_files` -> `setup::fetch_files` -> `fetch_planned`; `Catalog::prefix` / `picture` fetch a header prefix and pictures, not model files | see A1 |
| DoD 2 | `assets` with sidecars, previews, header, scan, deletion | see A2 | `cargo test -p art-server assets`: 9 passed |
| DoD 3 | Recipe LoRAs, tools and routes, docs | see A3, A4; `docs/mcp-skill.md`, `docs/ARCHITECTURE.md`, `docs/SOURCES.md` updated | tests above |
| DoD 4 | All checks green; six languages | 12 new keys in each of `crates/art-server/locales/{en,ru,zh,es,fr,pt}/server.ftl` | `i18n::tests::every_key_is_in_every_catalogue`, `no_catalogue_keeps_a_message_the_code_never_asks_for`, `every_call_formats_in_every_language_with_its_arguments`: passed |
| L3 DoD | Report written; route-tool test passes; six languages in step | this file | see above |

### Row of the spec -> what was built -> file -> test

| Row | Built | File | Test |
|---|---|---|---|
| J8, J16 | a missing LoRA is an error with a code, never skipped; default weight 0.75; wrong family refused with both families | `src/create/recipe.rs`, `src/create.rs` | `a_lora_of_a_recipe_becomes_its_file_or_is_refused_by_code` |
| J27, D.2 | "installed" on cards, versions and files by SHA-256 | `src/catalog.rs`, `src/app/catalog_api.rs`, `src/assets.rs` | route test |
| J31 | folder by kind and family, numeric suffix, resume across a restart, SHA-256 after the download, a separate `metadata` phase after the bytes | `src/assets/layout.rs`, `src/app/downloads.rs`, `src/setup.rs` | layout test, downloads test |
| J32 | pictures and the header prefix go through the catalogue's politeness; a folder that cannot be read fails the scan and nothing is forgotten | `src/catalog.rs`, `src/assets/scan.rs` | existing `catalog::net` tests; the unreadable-folder case is not tested |
| J34 | `.civitai.info`, `.metadata.json`, `.cm-info.json` read only; `<stem>.preview.<ext>` as a cover | `src/assets/sidecar.rs`, `src/assets/previews.rs` | foreign sidecar test, install test |
| J35 | triggers from site, sidecar, header, deduplicated, marked; tag frequencies | `src/assets.rs`, `src/assets/safetensors.rs` | triggers test |
| J36 | examples kept locally with prompts and parameters | `src/assets/previews.rs` | install test |
| J38 | deletion to the system bin, `freed_bytes` in the answer | `src/assets.rs` | deletion test |
| J45 | header before the download with one Range request | `src/catalog/net.rs`, `src/catalog.rs`, `src/app/assets_api.rs` | route test |
| J2, J18, J53 | not built beyond the header facts: see Notes | | |

### What changed in `FileSpec` / `Downloads`

- `FileSpec` itself is unchanged (pinned, `'static` strings). Its owned twin is `LooseFile` (`id`, `url`, `dest_rel`,
  `size: Option`, `sha256: Option`, `key_of`, `meta`); both convert into the private borrowed `Wanted`, which is what
  `probe`, `download_range`, `download_whole`, `publish` and the new `fetch_planned` take. `send` gained an optional
  bearer.
- `fetch_components` keeps its planning (neighbours, records, archives) and calls `fetch_planned`; `fetch_files` plans
  loose files and calls the same `fetch_planned`.
- `Downloads`: `start_files`, `set_file_hooks`, `FileHooks`, the files of a loose job persisted in the state file,
  `start(ids)` resuming a stopped loose job, `DownloadJob.label`. `run` takes either kind of work.
- Still on the old shape (`&FileSpec`): the manifest, `part_path`, `record_path` / `read_record` / `write_record*`,
  `file_space_needed`, `take_from_neighbor`, `setup/installed.rs`, `scripts/readme-downloads.rs`, `lib.rs` exports.

## Commands run

From the root of the copy (`D:\Projects\TEMP\music-studios\_ab\L3-f`), last run after the final edit:

| Command | Exit | Result |
|---|---|---|
| `cargo test -p art-server assets` | 0 | 9 passed, 0 failed (241 filtered out) |
| `cargo test -p art-server catalog` | 0 | 42 passed, 0 failed (208 filtered out) |
| `cargo test --workspace` | 0 | art-server lib: 245 passed, 0 failed, 5 ignored; the other crates: 8, 3 and 6 passed (2 ignored), 0 failed |
| `cargo build -p art-server` | 0 | 0 warnings |
| `cargo check -p art-server --tests` | 0 | 0 warnings |

An earlier `cargo test --workspace`, before `docs/mcp-skill.md` was updated, failed 1 test
(`app::tools::tests::every_tool_is_in_the_skill`); it passes now. Before my change the workspace built and its tests
were not run by me, so I do not know its earlier count.

## Unverified

- Everything live: the running service, the window, real Civitai and Hugging Face downloads. In particular that
  ureq drops the `Authorization` header when Civitai redirects a download to its storage (I rely on ureq's default,
  not on a test), and that a real download address answers the Range request of `catalog_peek`.
- Pausing a loose-file job in the middle of a download: it shares the pause flag and the chunk manifest with
  components, but no test pauses one; only the restart-and-continue path is tested.
- `desktop/src-tauri` (`cargo check` there) was not run. `DownloadJob` gained an optional field `label`.
- The window does not know the new routes: `frontend` was out of bounds.
- A real run with a LoRA on a real engine: both listed families have `lora: false`, and so does the test engine;
  the accepted path is tested with the test family's `caps.lora` switched on inside a unit test.
- The scan of an unreadable folder (an offline drive), videos among examples (they are skipped, not kept), a
  safetensors header larger than 64 MiB (refused as `header_too_large`).
- The download tests use a loopback HTTP server (`src/setup/testserver.rs`) on `127.0.0.1`; nothing leaves the
  computer, but they do open a local socket.

## Notes

- No new dependency. `Cargo.toml` and `Cargo.lock` are unchanged.
- Decisions left to me:
  - The owned twin (`LooseFile`) instead of `Cow` in `FileSpec`: the manifest's `const` tables and
    `scripts/readme-downloads.rs` (outside my folders) stay as they are, and "the site did not state it" is `None`
    rather than an empty pinned string.
  - A file is named in the routes by its name on the site: part 1's `FileRef` has no file id. The sidecar's `file`
    is that name.
  - `POST /catalog/install` and `GET /catalog/peek` also take `adult` (the "18+" switch `catalog_entry` takes),
    because a page is read again to pick the file. The tools call the file argument `name`, so the journal line
    names the file.
  - Install answers `{download, file}` or `{installed: id}` when the content is an asset already.
  - `GET /assets` looks through the folders on every call, so two listings count as the two scans a hand-put file
    needs. `POST /assets/scan` answers the same list plus `pending`.
  - A card is also marked installed by the page an asset came from (source + entry), because Hugging Face's search
    lists no hashes; files and versions are marked by SHA-256 only.
  - Family of a hand-put file: our sidecar, else a foreign sidecar's base in Civitai's words, else the folder name
    when it is a family id. The header's base is shown but maps to no family (J53's "family by tensor names" is
    not built; J2 and J18, reading a foreign models folder in place, are not built either).
  - Deletion leaves other managers' sidecars where they are (they are read only). The pictures of an asset stay
    when another file with the same content remains.
  - A confirmed unverified download whose content turns out to be an existing asset is kept as a second file and
    listed under that asset's `copies`.
  - `assets_scan` is journaled as "update model"; the window's journal words (`frontend`, not mine to edit) have no
    verb for a scan.
- Tool use: code was read and changed through Serena. Deviations: the `use` blocks and a few line ranges of
  `setup.rs`, `catalog.rs`, `app.rs`, `lib.rs`, `create.rs`, `create/recipe.rs`, `app/downloads.rs`, `app/state.rs`,
  `app/router.rs` and `app/catalog_api.rs` were read with `sed`/`grep` (import lines are not symbols), and `grep` was
  used to find line numbers. No file was changed by a script.
- `replace_symbol_body` dropped the doc comments of `send`, `probe`, `verify_progress` and `part_path` in
  `setup.rs`; I put them back with `insert_before_symbol`, text unchanged.
- Contradiction with the task file: it says the crate's download tests show how the HTTP side is faked. They do not
  fake HTTP (the existing tests never fetch); I added the loopback server for it.

## Changelog line

### Added

- **Installing models and LoRAs from the catalogue**: a file of a model's page is downloaded by the studio's
  downloader into `models/<kind>/<family>/`, checked against the size and SHA-256 the site stated, and kept with
  its cover, examples and trigger words; what a file's header says (base, kind, trigger words) can be read before
  the download; installed files are listed, shown with their pictures and deleted to the recycle bin; a LoRA is
  added to a picture's recipe by its id and weight, and a recipe whose LoRA is missing or of another family is
  refused with the reason.
