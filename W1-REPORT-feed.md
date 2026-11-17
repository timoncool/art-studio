# W1 report: feed (branch w1-feed)

Commit: 9d956dcc4f3b39ca1b3066c5877450dd049b04a3 (on top of 8b0ddf5). Side: window only (`frontend/`). The service, the router and the tool catalogue are untouched. All paths below are under `frontend/src/components/create/` unless stated.

## Rows

| Row / requirement | What changed (file:line) | Proof |
|---|---|---|
| C.3 cells: live preview, queue place, per-cell error | `Strip.tsx:14` (`Cell`), `feedLogic.ts:26` (`cellOf`), `useUnitLabel.ts`, css `.cr-ov .cr-tkbar .cr-tk.bad` | `tests/feedLogic.test.ts` "cellOf" (4) |
| C.3 collapsed 72 px / expanded 304 px, density (K1) | `Strip.tsx` density button, `feedStore.ts` `toggleDensity` (kept in localStorage), css `.cr-strip.dense` | live check only |
| K1 preview on hover and focus | `Strip.tsx` `peek` (fixed card, 384 px thumb) | live check only |
| K1 drag of a work, type `application/x-art-work` | `feedDrag.ts` (`dragWork`), `feedLogic.ts` (`WORK_DRAG`); sources: cells, batch thumbnails and the picture in `Stage.tsx` | live check only (no drop target yet: slots are stage 3) |
| C.3 selection: Ctrl/Shift click, checkbox on hover/focus, keyboard | `Strip.tsx:73` (`PickBox`, labelled with the task title, `data-mcp-row` on the cell), `Strip.tsx:127` (list `onKeyDown`, roving tabindex), `feedLogic.ts:64` (`pick`), `feedLogic.ts:99` (`feedKey`, Ctrl+A by `code`, so any layout) | `feedLogic.test.ts` "selection" (6), "feedKey" (5) |
| C.3 batch bar: like, dislike, delete with Undo, as reference, download | `BatchBar.tsx:11`, `feedStore.ts:138` (`removeWorks`), `feedStore.ts:96` (`commit`), `feedLogic.ts:138` (`batchFor`), `feedLogic.ts:145` (`marksToFlip`), `feedLogic.ts:125` (`withoutWorks`) | `feedLogic.test.ts` "works of selected cells", "batchFor", "marksToFlip" |
| Delete keeps the screen consistent | `feedLogic.ts:181` (`activeAfter`) used in `removeWorks`: the active task, unit and mode of the store move off a hidden picture; a commit drops the deleted works from `lineage` and `marks`; `CreateScreen.tsx` flushes pending deletions on leaving the screen | `feedLogic.test.ts` "activeAfter" (4) |
| I3 link to the source | the strip starts at the source work; a parent the feed has not loaded is read (`feedStore.ts:183` `ensureLineage`); a removed parent (`work_not_found`) ends the strip with a muted "Source removed" chip and no alert (`Lineage.tsx:40`); a cell of a derived task carries a link icon | `feedLogic.test.ts` "stepsOf" (3), "a work the feed has not loaded" (2) |
| I5 lineage strip: repeat step, branch from step, create similar | `Lineage.tsx` (a thumbnail chip per step with a menu), `feedStore.ts:179` (`branchFrom`; `repeatStep`, `similar`, `showWork`), `feedLogic.ts:194` (`stepsOf`), `feedLogic.ts:210` (`repeatRecipe`, `similarRecipe`), `mergedTasks` at `feedLogic.ts:224` | `feedLogic.test.ts` "recipes of a step" (2) |
| K19 picture menu in groups, from "More" and from a right click | `PictureMenu.tsx:19` (`MenuGroups`), `PictureMenu.tsx:47` (More: dimmed items with the reason), `PictureMenu.tsx:59` (`PictureContext`: right click on a cell, a batch thumbnail or the picture; unavailable items left out), `feedLogic.ts:158` (`menuFor`), `pictureActions.ts` | `feedLogic.test.ts` "menuFor" (4) |
| Palette commands, six languages | `FeedCommands.tsx:10` (`useCommands("create-feed")`), keys `create.feed.*`, `palette.groups.create` in all six locale files | `locales` and `noHardcodedText` tests pass |

K19 items as built (row text: Continue, Use as, Repeat, Compare, Find in the gallery):
- Continue: edit on the canvas (dimmed, stage 5), new project from the picture (dimmed, stage 5), enlarge, extend.
- Use as: reference (dimmed until the references section is on main), as control (dimmed, stage 6), prompt template (dimmed, "not connected yet").
- Repeat: create similar, prompt and settings to the form, prompt only to the form, seed to the form.
- Other: compare (dimmed, "not connected yet"), find in the gallery (dimmed, "not connected yet"), open, download, move to the trash.

## Commands run

All from `_ab/L2-d/frontend`:

- `npx tsc -b` : no output (clean)
- `npm test` : 17 files, 244 tests passed (tests/feedLogic.test.ts alone: 38)
- `npm run lint` : no warnings, no errors
- `npm run build` : built
- `npx vitest run tests/mcpBridge.test.ts` : prints 10 `ECONNREFUSED` lines for the missing service, and passes; so the `ECONNREFUSED ::1:3000` noise in the full run is that file's, not this change's.

Not run: the Rust gate (no service change).

## How main checks it live

Needs the dev service (port 8798) and `npm run build` of this branch.

1. Make two tasks (one of count 4). In the feed: the tile shows the count, the live preview frame and `step/steps` while running, the clock and the place while queued. Expand the list (304 px): the line under the prompt reads "Step s of N" or "In the queue: n". The density button (next to the toggle, visible when the list is open) makes the tiles 56 px.
2. Hover a finished tile: a preview card appears to its right. Tab to a tile: the same.
3. Hover or focus a tile: a checkbox shows in its corner. Ctrl+click a second tile, Shift+click a third: a range is selected and the bar "Selected: N pictures" appears at the top of the centre. Arrow keys move the focus, Space marks, Shift+arrows extend, Enter opens the viewer, Esc clears, Ctrl+A selects all (also on a Russian layout).
4. Bar: Like marks all (press again: unmarks), Download saves the files (the browser may ask once to allow several downloads), Delete hides the pictures at once and shows "N pictures moved to the trash / Undo"; with a hidden picture the stage shows the next one and Enlarge acts on it. Undo brings them back; after 6.5 s the files go to the trash. "As reference" is dimmed with the reason.
5. Make an enlargement of a picture: the strip under it shows creation > enlargement with thumbnails. Click a step: Show this picture, Repeat this step (new task, the step's seed, 1 picture), Branch from here, Create similar (new seed). Delete the source picture, wait 6.5 s, reload and open the enlargement: the strip starts with a muted "Source removed" chip, no alert.
6. "..." under the picture: groups Continue, Use as, Repeat, Other, dimmed items carry their reason as a tooltip.
7. Right-click a tile, a batch thumbnail and the big picture: the same menu at the pointer without the dimmed items. Esc or a click away closes it.
8. Ctrl+K, type "similar", "select all", "undo": the commands are listed in the group "Create".
9. Drag a tile or a batch thumbnail: the drag carries `application/x-art-work` (check in a drop handler or the devtools).

## Unverified

- Nothing was run in a window or against a service (the task forbids starting them): all the checks above are for main.
- Position of the hover card and of the right-click menu under the interface scale: `document.documentElement.style.zoom` is set by `lib/uiScale.ts`; I divide pointer and rect coordinates by `pageZoom()` as `lib/useFloatable.ts` does for its clamp, but I did not see it at 110 % or 150 %. No float helper in the repo fits (`useFloatable` drags panels).
- Posting a prepared recipe back: I read `create/recipe.rs` `prepare_for`. A work's recipe is accepted again: an extension recomputes its width and height, an unknown `raw` key is refused only if the family lacks it, the seed is taken as given. Not run against the service; an upscale recipe posted with its width and height is the case to try first.
- Several downloads in a row depend on the browser allowing them.
- The concept page `mockups/create-proto.html`: the tile (72 px, count badge bottom right, accent outline), the steps chain (28 px chips, the last one accented) and the strip widths (104 / 304) are kept as in the proto's css. Added to the concept: a 20 px thumbnail inside each step chip, the checkbox and status badges on the tile, the batch bar. The proto has no "More" menu to compare with.

## Blocked

- Search and filters of the feed: need a service route (`GET /works` takes no text, model, mark or date filter); next wave.
- Undo of a deletion as a real restore: the service has `DELETE /works/{id}` only (moves to the system trash) and no restore route. The window hides the works and sends the DELETE when the Undo window (6.5 s) ends, also when the screen is left or the page hides; a failed DELETE is shown with its detail. A "restore from the trash" route would let Undo work after the files are gone.
- "As reference" (bar, menu, palette): `components/create/sections/references/` is not on `main`. `feedStore.ts` reads `addReference(work)` from `sections/references/index.ts` through `import.meta.glob`; until it exists the action is dimmed with the reason. The section must export `addReference(work: string): void`, or the call in `takeAsReference` needs adjusting.
- Drop targets for `application/x-art-work`: the slots of the form are stage 3.
- K19 items that need other stages or screens and stay dimmed: edit on the canvas, new project from the picture (stage 5), as control (stage 6), prompt template, compare, find in the gallery (no such feature in the window yet).
- I5: the prompt history with branches ("the prompt has its own history") and the mask of a step (stage 5) are not built; "Retry" on a failed cell is not built either (the cell shows the reason; the picture can be made again with "Create similar" only from a finished one).
- Repeat settings by Shift+A/R/P/S/D (SCREENS section 18) are not bound; the same actions are in the menu and the palette (prompt, seed) except "size", which is not built.

## Changelog

### Added
- **Feed cells** show the live preview frame, the step, the place in the queue and failures; the list can be made compact and shows a preview on hover.
- **Selecting pictures in the feed** with Ctrl and Shift clicks, a checkbox in the corner, and the keyboard; a bar for like, dislike, download, delete and use as reference.
- **Delete with Undo**: pictures leave the feed at once and go to the trash after the Undo window.
- **Lineage strip** under the picture: every step can be repeated, branched from or made similar; a source the feed has not loaded is read, a removed one is marked.
- **Picture menu in groups** (Continue, Use as, Repeat, Other) from "More" and from a right click, with the unavailable items dimmed and their reasons.
- **Dragging a picture** from the feed, the batch thumbnails and the stage carries its id as `application/x-art-work`.
- **Palette commands** for the feed, the batch, the picture menu and the lineage.

### Changed
- **The "More" menu** under the picture is the grouped picture menu; its delete now has Undo.

## Notes

- Decision for main: the task file says "upscale" is stage 5 and should be present and disabled in the picture menu. It already works through the mode row, so the menu item is enabled by the model's capability like the button. Disabling it would remove a working action; switch it off in `menuFor` (`feedLogic.ts:158`) if you want the task file's reading.
- `chainOf` (operations only) was replaced by `stepsOf` (works with their operations); its tests moved to `feedLogic.test.ts`. `remove` of `createStore` was replaced by the feed's deferred delete; `createStore` got `enqueue` (the former internal `queue`).
- `art.deleteWork(id, keepalive)` got a second argument for the page-hide flush (`lib/art.ts`).
- The batch bar sits over the centre (`.cr-bars`), not over the strip: the strip is 104 px wide. The spec's central-grid feed differs from the customer's concept (left strip); the concept and the task file win.
- Selection unit: a cell is a task; the batch acts on every finished picture of the selected cells (the count is in the bar). Single pictures of a batch are not selectable separately (use the picture menu).
- Click on a cell still selects the task and recalls its form (as before); Enter opens the viewer.
- "Branch from here" for an upscale or extend step shows that picture only: `recalled()` gives the form nothing for pictures not made from words.
- "Repeat this step" sends the step's own seed (`origin.seed`) with count 1, so a create step gives the same picture again; "Create similar" drops the seed.
- Enlarge and extend from a menu of a picture that is not on screen first show that picture, then switch the mode.
- Process slips: new css rules were appended with `cat >>`, and `sed -i` was used for one rename and small replacements in `feedStore.ts`, `FeedCommands.tsx` and `CreateScreen.tsx`. `git show --stat` shows no whole-file rewrites; tsc, lint, tests and build are clean.
- `w-logs/` in the copy root holds the command logs and is not committed.

## Fix round 1

Commit: 18bec4a06c5615a41f61d2b31a531c6c8f1e9a14. This section replaces the earlier "Blocked" lines for Retry, size, the prompt history and the keys; the older lines above stay as written.

| Required item | What changed | Proof |
|---|---|---|
| Gate: build warning "chunks larger than 500 kB" | `frontend/vite.config.ts`: `build.rolldownOptions.output.codeSplitting.groups` splits react, i18n, motion and the rest of `node_modules` into their own chunks (index chunk 909 kB -> 388 kB, largest 388 kB). The limit is not raised. | `npm run build`: 0 warnings (`w-logs/gate-build2.log`) |
| 1. "Open" from the menu of a cell that is not active | `pictureActions.ts` `runMenuItem` case "open": `feed.showWork(work).then(task => task && create.set({ viewing: work }))` | no unit test (needs the window); see "How main checks it live" 2 |
| 2. Size in the Repeat group | `MenuItemId` "size", `feedLogic.ts` `menuFor` (dimmed with `create.feed.sizeUnknown` when the picture's size is unknown), `pictureActions.ts` sets `exactSize` from the unit's size, palette command `create-feed-size`, locale `create.feed.menu.size` in six languages. The summary chip of the form now shows `W×H` while `exactSize` is set (`Composer.tsx`) and `CreateScreen.tsx` `planKey` includes it, so the plan line refreshes | `feedLogic.test.ts` "menuFor" (size enabled / dimmed) |
| 3. Failed cell: what to do, code, Retry | `Strip.tsx` `Cell`: line "Not made (code)" + hint "Press Retry, or change the settings and create again.", a Retry button (sibling of the main button, tab-reachable, exempt from the list's Enter/Space handler) that calls `enqueue(task.recipe, size)`; disabled with a reason when the task has no recipe; palette command `create-feed-retry`. `Refusal` got the typed `code` field (`lib/art.ts`) so the service's code shows in brackets | no unit test (the cell is a component); see live check 3 |
| 4. Keys U, V, E | `feedLogic.ts` `feedKey` (by physical key, no Ctrl/Meta/Shift/Alt, so Ctrl+V of K20 is untouched), `Strip.tsx` `onKeyDown`, `pictureActions.ts` `runKeyItem` (a gated item shows its reason as a notice instead of doing nothing). U = enlarge (gated by the model), V = create similar, E = edit on the canvas (stage 5: shows "Comes with the canvas") | `feedLogic.test.ts` "feedKey" new case |
| 5. Prompt history with branches (I5) | `promptHistory.ts` (pure): the distinct prompts of the feed newest first, `branchedFrom` / `branchesOf` (a prompt made from a picture of a task with another prompt is a branch of that prompt), `stepHistory` (Alt+Up older, Alt+Down newer, the draft comes back, an edited text is a new draft and the entry it came from stays). `feedStore.ts` `stepPrompt` / `promptParent`; `FeedCommands.tsx`: Alt+Up/Down in the prompt textarea (inside `.cr-composer`) and three palette commands | `tests/promptHistory.test.ts` (5) |
| 6. Deferred delete: tests and the race | `feedStore.ts`: new `sent` list. A commit takes only the works that are not `sent`, marks them `sent` before the first await, and removes them from `hidden` / `sent` when the answers are in, so timer + leaving the screen + `pagehide` send each DELETE once. `undoRemove` during a commit keeps the sent works hidden and shows `create.feed.undoTooLate` (six languages, plural forms). `BatchBar` and the "Undo" command offer Undo only while something is still pending (`pendingOf`). | `tests/feedStore.test.ts` (7, mocked `art.deleteWork`, fake timers): hidden at once then one DELETE after `UNDO_MS`; Undo before the timer sends nothing; a failed DELETE brings the work back and sets `deleteFailed`; `flush` on leaving sends once; timer + flush + pagehide send once; Undo during the DELETE says "too late"; the screen moves off a deleted picture |
| Cheap notes | After Delete the focus goes to the next cell (`Strip.tsx`). The ECONNREFUSED sentence of the first report was wrong: `tests/createLogic.test.ts`, `tests/feedStore.test.ts` and `tests/promptHistory.test.ts` print such lines too (they import the stores, which open the service connection); not caused by this change. | |

Keys of SCREENS section 18, row "Создание, фокус в ленте", account:
- Bound in the feed: arrows, Space, Enter, Del, Esc, Ctrl+A, U, V (create similar), E (shows the reason until stage 5).
- Not bound here: Ctrl+Enter, Ctrl+Shift+Enter, Ctrl+Alt+Enter, Shift+X, Alt+A belong to the form and queue (launch, queue tasks) and to the key registry of `w2-keys`; `/` search needs the service route of the feed search (Blocked above); `I` pins the "Details" panel, which does not exist in the window yet; Ctrl+V of an image from the clipboard is K20, another task.
- V is "create similar" (new seeds, the "more like this" of A10). The "slightly / strongly different" variations of A10 need the variation seed of the service and belong to `w1-launch`.
- Shift+A/R/P/S/D of the viewer row are the viewer's (`w1-viewer`).

### Blocked (after this round)

- Prompt history that survives the session, with search, global and per project (B18, P1): the service part is `w1-projects`; the in-field behaviour of the textarea belongs to `w1-prompt`. This task built the history of the feed's own tasks and bound Alt+Up/Down by a window listener that acts only inside `.cr-composer`, so it works without editing the textarea; when `w1-prompt` and `w1-projects` land, main should point the textarea at the service history and keep `promptHistory.ts` for the branch links.
- Unchanged from above: feed search and filters (no service route), K44 stacks (stage 7), the real "restore from the trash" (no service route), "as reference" until `sections/references` exists.

### Commands run (round 1)

From `_ab/L2-d/frontend`:
- `npx tsc -b`: clean.
- `npm test`: 19 files, 257 tests passed (`w-logs/gate-test2.log`).
- `npm run lint`: clean.
- `npm run build`: built, 0 warnings.
- `git diff main...HEAD --name-only` lists no `.rs` file, so clippy has nothing to check in this branch (no Rust file changed).

### How main checks it live (round 1)

1. Right-click a tile that is not the active one, choose Open: the picture is shown and the viewer opens on it.
2. Right-click a finished picture, group Repeat, "Size to the form": the form's summary chip shows the picture's `W×H` and the next task is made at that size.
3. Make a task fail (an unavailable model or a stopped engine): the tile shows "Not made (code)", the hint and a Retry button; Retry queues the same recipe as a new task. Tab reaches the button; Enter and Space on it press it.
4. Focus a finished tile and press U (enlarge: the mode row opens), V (a similar picture is queued), E (a notice "Comes with the canvas"); with Ctrl held nothing of the feed happens.
5. Delete two pictures, press Undo within 6.5 s: they come back. Delete and leave the screen: one DELETE per picture (network tab).
6. In the prompt field press Alt+Up several times: the prompts of earlier tasks appear, Alt+Down returns to the draft. Palette: "The prompt this one was branched from" is enabled after an enlargement or similar made from a picture whose task had another prompt.

### Process notes (round 1)

- `sed -i` was used once to add the third argument of `ArtError` in `tests/feedStore.test.ts`; all other changes went through Serena or Edit.
- `Composer.tsx` and `CreateScreen.tsx` got one-line edits outside the feed (the summary chip and the plan key); the merge with `w1-prompt` / `w1-launch` may need a look there.
- `vite.config.ts` changed (the build gate); every other branch whose bundle grows will hit the same warning.

## Fix round 2

1. Shift+click range: `pick()` takes a `from` cell (the focused cell before the click, passed by `Strip.tsx` as `roving`) when there is no anchor, so click A then Shift+click C selects A..C, as Shift+arrows do. With neither anchor nor focus a Shift click still takes the one cell. Test added.
2. Palette: added `create-feed-prompt`, `create-feed-promptOnly`, `create-feed-seed` (prompt and settings, prompt only, seed to the form). Correction to the first report: before this round the palette had no seed and no prompt-only command; the line "in the menu and the palette (prompt, seed)" was wrong.
3. Prompt branches: `branchesOf` is now reachable. The palette lists up to 8 prompts branched from the current prompt as commands "Prompt branched from this one: ..." (new key `create.feed.promptBranch`, six languages), next to the parent command. The window has no on-screen list of branches; the palette is the only way to reach them.

Checks: npm test 19 files, 258 tests; lint, tsc -b, build clean.
