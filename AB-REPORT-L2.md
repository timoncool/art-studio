# Task L2: the Models screen - report

All paths are under `frontend/`. The look of the screen is UNVERIFIED: no service, dev server or window was started (the rules of
the series forbid it), nothing was clicked. What is proven is proven by `tsc`, `eslint` and `vitest`.

## Requirements

| # | Requirement | What was changed | Proof |
|---|---|---|---|
| 0 | The screen is shown for the rail section `models` | `src/App.tsx:18,122`; `src/components/models/ModelsScreen.tsx:35` | `npm run build` exit 0 |
| 1 | Header row: `.kick` heading, tabs Mine / sources from `/catalog/sources` with a key mark that opens the key sheet, the "find or add" field (word filters; pasted or entered link / `owner/name` opens the entry), filters: kind, base families (multi-select where the source takes several, default = families of the program's sets, "any base" one click), sort, period (only where the source has it), "18+" (off by default, kept in `localStorage`), tile size slider (kept in `localStorage`) | `ModelsScreen.tsx:112-173`; store `modelsStore.ts:72` (`setTab`, `setText` with a 400 ms pause, `setFilters`, `toggleFamily`, `anyBase`, `setAdult`, `setTile`); logic `modelsLogic.ts:33` `recognise`, `:53` `familiesFor`, `:57` `filtersFor`, `:62` `toggleFamily`, `:68` `searchQuery`, `:92` `clampTile`, `:259` `wantsKey`; client `src/lib/catalogClient.ts`, types `src/lib/catalog.ts` | `tests/modelsLogic.test.ts` "the find-or-add field" (4 tests), "the search query" (4 tests), "keeps the tile size inside its range", "marks a tab whose site keeps something behind a key": passed |
| 2 | Grid: 2:3 tiles, cover fills the tile, gradient with name (2 lines) and author, kind and base chips, downloads and likes, access marks (early access with date, paid, gated), blur by adult level growing with the tile size until "18+" is on, muted video cover playing on hover or focus, "no recipe for this family" mark, infinite paging by `cursor` with "more is loading" and "nothing more" rows, empty and error states | `ModelTile.tsx:10,24`; `Cover.tsx:7`; `Failure.tsx:9`; `ModelsScreen.tsx:175-203` (sentinel `:200`, `IntersectionObserver` `:90-98`); store `search`, `more`, `retryMore`; logic `blurRadius` `:87`, `baseWord` `:106`, `failureView` `:244`; `models.css` | tests "blurs by the level and the tile size until 18+ is on", "names a base by the program's family when it is one", "failures" (4 tests): passed. Rendering UNVERIFIED |
| 2a | Hover cycles example pictures | NOT BUILT: the search answer (`Card`) carries one `cover` and no further media, so the condition of the task ("only when the search answer carries more than one media") is never true with this service | - |
| 2b | "Installed" frame and mark on catalogue tiles | Switched off, see "Depends on catalogue part 2". The frame and the mark exist and are used by the tiles of "Mine" (`SetTiles.tsx:38,41`, `.md-tile.installed`) | - |
| 2c | Virtualisation | Not built and not measured (the window was not run). Tiles carry `content-visibility: auto` with an intrinsic size and lazy pictures (`models.css`, `.md-tile`) | UNVERIFIED |
| 3 | Model page: right-hand sheet `max(880px, 62%)`, whole screen below 1200 px; left / right step to neighbouring tiles; Escape closes; left: description collapsed after 8 lines with "more", gallery of examples with prompt, parameters, "needs: ..." for the LoRAs an example names, "To the generator" (prompt, negative, size when the model accepts it, steps, seed; switches to Create), click opens the existing `Lightbox`; right, in order: Download block, trigger words with "all into the prompt", versions with marks / date / hash, licence icons with words on hover, "what is missing" | `ModelPage.tsx:45` `Licence`, `:64` `Body`, `:231` `ModelPage`; store `open`, `close`, `step`, `setVersion`; logic `exampleRecipe` `:185`, `sizeAccepted` `:153`, `setFor` `:206`, `withTriggers` `:216`, `versionMarks` `:145`, `fileInstalled` `:137`, `dateWord` `:224`; Create store `src/components/create/createStore.ts:44,46,69,97-99,156-161`; Lightbox `src/components/viewer/Lightbox.tsx:23-24,346`, `lightboxLogic.ts:48` | tests "an example into the generator" (8 tests), "what is installed" (3 tests), "writes a site's date in the window's language": passed; `tests/lightboxLogic.test.ts`, `tests/createLogic.test.ts` still pass. Rendering UNVERIFIED |
| 4 | Tab "Mine": the program's sets as the same tiles (cover = newest work made with the set, else a quiet placeholder with the family's name), "not installed · size · Download" and progress with the logic of `ModelList`, not a copy | `SetTiles.tsx:19`; the logic of `ModelList` moved into `src/components/create/useModelInstall.ts:31` and `src/components/create/ModelInstall.tsx:8,15,25`; `src/components/create/ModelList.tsx` now uses them; logic `coverWork` `:115`, `matchesWord` `:110`, `programFamilies` `:99` | tests "takes the newest finished work of a set as its cover", "filters the sets by a word of the name"; `tests/modelDownload.test.ts` still passes. Rendering UNVERIFIED |
| 4a | Installed assets after the sets | Switched off: `/assets` does not exist | - |
| 5 | Keys of the sites: sheet from the tab's key mark (and from a failure about a key): what the key is for, password field (`data-mcp-secret`, never filled back), "Check and save", "Remove", a key from the environment is named with its variable and cannot be edited, errors shown with the service's words | `KeySheet.tsx:15`; `Failure.tsx:29`; `ModelPage.tsx` (file row "needs a key" with the link to the sheet) | `npm run build`, `npm run lint` exit 0. Behaviour against the service UNVERIFIED |
| 6 | Keyboard: `/` focuses the search, arrows move between tiles, Enter opens, Escape closes the sheet, one focus ring per control; the status line names these keys while the screen is open | `ModelsScreen.tsx:23` `gridKey`, `:76-88`; `ModelPage.tsx:243,253-263`; logic `stepIndex` `:125`; `models.css` (`.md-screen :focus-visible` and the three controls that keep their own ring) | test "moves the focus by arrows and stays at the edges": passed. In the window UNVERIFIED |
| 7 | Texts in six languages, group `models`, same keys and order | `src/locales/{en,ru,zh,es,fr,pt}.json` (`"models"` at lines 538 / 542 / 536 / 540 / 540 / 540); `tests/i18nAllowlist.ts:21,26` (LoRA, VAE in all languages; "Description", "Versions" in French) | `tests/locales.test.ts`, `tests/noHardcodedText.test.ts`: passed |

## Depends on catalogue part 2 and is switched off

`/catalog/install`, `/assets` and `/catalog/peek` are not in `crates/art-server/src/app/router.rs`; no code calls them.

- The Download button of every catalogue file is shown disabled with the title `create.soon` (`ModelPage.tsx`, the Download block).
  The state "downloading with percent" of a catalogue file is therefore never shown.
- Nothing of the sites is known to be installed: `INSTALLED` in `modelsStore.ts:12` is an empty constant. `fileInstalled` and
  `versionMarks` are written and tested, and the page already asks them, so every file reads "not installed" and no version reads
  "in the library" or "newer" until a list of installed assets fills that constant.
- No "installed" frame on catalogue tiles: a search card carries no file hash, so it needs the assets list with source and id.
- Tab "Mine" shows the program's sets only.
- "What is missing" works from the program's sets: a set of the version's family that is not installed (with the same download
  button as "Mine"), or "no recipe for this family".

## Commands run

From `D:\Projects\TEMP\music-studios\_ab\L2-f\frontend`:

- `npx vitest run tests/modelsLogic.test.ts`: exit 0, 1 file, 30 tests passed, 0 failed.
- `npm test`: exit 0, 14 files passed, 181 tests passed, 0 failed. The output carries `AggregateError ... ECONNREFUSED ::1:3000`
  lines printed by test files that import `src/lib/api.ts` (seen when running `tests/mcpBridge.test.ts` and
  `tests/bridgeCommands.test.ts` alone, which this task did not touch); they fail no test.
- `npm run lint`: exit 0, no errors, no warnings.
- `npm run build` (`tsc -b && vite build`): exit 0, 2611 modules. One warning: "Some chunks are larger than 500 kB" (the bundle
  is 868 kB). Whether it was printed before this change was not checked by building the old tree; this change adds a small part of
  that size.

## Unverified

- Everything visual and everything against a running service: layout, the sheet widths, the blur, video covers, paging by
  scrolling, the key sheet, the countdown of `rate_limited`, focus return to the tile, the Lightbox on remote pictures.
- Performance above 500 tiles was not measured.
- That real answers of Civitai and Hugging Face match the types of `src/lib/catalog.ts`: the types were written from
  `crates/art-server/src/catalog.rs` by reading, not from a live answer.
- The MCP bridge (`ui_*` tools) on the new screen was not exercised.

## Notes

Decisions the task left open:

- A link opens its entry on paste and on Enter; while typing, the text only filters (after a 400 ms pause), so `owner/name`
  typed letter by letter does not open half an id.
- Hugging Face takes one family per search (`many_families: false`): its chips replace each other and the default is the first
  family of the program's sets; Civitai starts with all of them.
- Filters are kept per source tab for the session; only "18+" and the tile size are kept between sessions, as the task asks.
- A blurred example does not open in the Lightbox, and a video example is not in the Lightbox gallery (the Lightbox shows
  pictures only). A remote picture has no Download button in the Lightbox: its `download` link would leave the window.
- "To the generator" switches the Create screen to a usable set of the example's family when the chosen set is of another
  family; otherwise the chosen set stays.
- A trigger chip adds that word to the Create prompt; "all into the prompt" adds all; words already there are not repeated.
- Tiles of "Mine": Enter or the button "To the generator" on a usable set chooses it on Create; on a set that is not installed
  Enter asks for its download.
- The cover of a set is looked for among the works the Create store loads (the newest 120).
- Retry after `rate_limited` is a button that stays disabled while the seconds count down.

Changes outside `components/models`:

- `createStore.ts`: `negative` and `exactSize` fields and the `fill` action. The Create screen has no field for a negative
  prompt and its panel shows the size as an aspect, so both travel unseen: `negative` is sent only while the model takes one and
  is dropped when a model is picked; `exactSize` is dropped when an aspect or a model is picked. The plan line of the composer
  shows the real size. A visible place for them on Create is a decision for the owner.
- `ModelList.tsx` was reduced to its markup; its download logic is the hook and the three small components named in row 4.
- `Lightbox.tsx` / `lightboxLogic.ts`: an item may carry `remote` addresses; works of the library behave as before.

Against the task file:

- The service answers failures as `{ error, detail, details }`, not `{ code, detail, details }` (`app/catalog_api.rs`, `failed`);
  the client reads `error` as the code.
- The Fluent text of `key_required` sends the person to "the settings, under Network"; this screen opens its own key sheet from
  the same failure.

Rules of the series:

- `tests/i18nAllowlist.ts` was edited once with the Edit tool before the second edit went through Serena; early in the task
  several existing `.ts` / `.tsx` / `.rs` files were read with shell `cat` / `sed` and Read instead of Serena. All changes to
  existing code files other than that one edit were made with Serena; new files were created with Write.

## Changelog line

### Added

- **Models screen**: a catalogue of models and LoRAs with pictures. The tabs are the studio's own sets, Civitai and Hugging Face; a word filters the list and a pasted link or `owner/name` id opens that model; filters by kind, base model, order and period, an "18+" switch and a tile size slider. A model's page shows the description, examples with their prompts and a "To the generator" button, the files, trigger words, versions and the licence. Keys of the sites are set from the tab. Downloading files of the sites is not connected yet.
