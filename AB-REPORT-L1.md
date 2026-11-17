# AB report L1: a past generation gives its prompt and settings back to the Create form

All paths are relative to the repository copy `_ab/L1-f`.

| # | What changed | Proof (actual result) |
|---|---|---|
| 1 | `frontend/src/lib/art.ts:35` type `Work` (fields of `Work` in `library/work.rs` + `favorite`, `disliked` of `Shown`; `timings` by `art-engine-api/src/run.rs`); `art.ts:88` `art.work(id)` = `GET /works/{id}` | `tests/createRecall.test.ts`, "applies what the list knows at once..." checks the asked address ends with `/works/w-a`: passed. `npm run build` (tsc) exit 0 |
| 2 | `frontend/src/components/create/createLogic.ts:4` `MAX_COUNT`; `:36` `aspectFor`; `:45` `Recalled`; `:48` `recalled`. `Panel.tsx` imports `MAX_COUNT`, its local constant is removed (one definition) | `describe("aspectFor")` 3 tests, `describe("recalled")` 10 tests: all passed |
| 3 | `createStore.ts:24` `TaskView.recipe?: Recipe`; `taskViews.ts:24` `fromTask` keeps `task.recipe` | `describe("fromTask")` 1 test: passed |
| 4 | `createStore.ts:74` (type), `:127-131` (`recallAsk`, `recallFrom`), `:231-246` action `recall` | `describe("recall")` 8 tests: at once + after the answer, second click asks nothing, stale answer of an earlier click, answer for a task no longer active, failure into `submitError`, picture from a picture, task not in the list, task with its own recipe / without a finished picture: all passed |
| 5 | `Strip.tsx:10,30`: `select(task.id)` then `recall(task.id)`. `Stage.tsx` `Thumbs` untouched (still only `select(task.id, unit.index)`) | lint + build exit 0; the click itself UNVERIFIED (no window) |
| 6 | `library/LibraryScreen.tsx:18-27` `again`: `select` + `recall` of the work's task; a work with no task sets the prompt as before | lint + build exit 0; the click itself UNVERIFIED (no window) |
| 7 | `frontend/tests/createRecall.test.ts` (new), network faked by stubbing the global `fetch` | `npx vitest run tests/createRecall.test.ts`: 22 passed, 0 failed |

## Commands run

From `frontend`:

- `npx vitest run tests/createRecall.test.ts` - 1 file, 22 tests passed, 0 failed.
- `npm test` - exit 0; 14 files passed, 173 tests passed, 0 failed.
- `npm run lint` - exit 0, no output from eslint.
- `npm run build` - exit 0 (`tsc -b` and `vite build`, 2597 modules). It prints the Vite warning "Some chunks are
  larger than 500 kB" (the bundle is 811.63 kB); I did not build the tree without my change to compare, see
  Unverified.

## Unverified

- The look and the clicks: I cannot see the window. A click in the left list, a click on a thumbnail of the
  stage and Library "Again" were not exercised in a running window; only the store action and the pure
  functions are tested.
- `GET /works/{id}` was not called on a running service: the type `Work` is written from reading the Rust
  structs, and the claim of the task file that the stored recipe carries `width`, `height`, `steps` was not
  checked against a real answer.
- Whether the "chunks larger than 500 kB" build warning existed before my change was not measured (no build of
  the untouched tree). My change adds about 40 lines of code, so it cannot be what takes the bundle over
  500 kB, but that is reasoning, not a measurement.
- The test runs print `AggregateError ... ECONNREFUSED 127.0.0.1:3000` lines to the console. They also appear
  when only the old tests `tests/createLogic.test.ts tests/mcpBridge.test.ts` run (counted: 4 there, 2 in my
  file alone), so they are not made by the new tests; I did not find what makes them.
- No Rust command was run: nothing under `crates` changed.

## Notes

Decisions the task file left to me, and places where I did not follow it to the letter:

- **No request for a picture made from another picture.** Item 4 says the action asks `art.work` whenever the
  task has no recipe and a unit has a work. For a task whose operation is not `create`, `recalled` is `null`
  with or without a recipe, so the answer could never reach the form; `recall` therefore returns before the
  request. Such a task never gets its `recipe` filled by `recall`. This is a deviation from the literal text;
  restoring the literal behaviour is one condition in `createStore.ts:235`.
- **Library "Again" for a task the Create store does not hold.** `recall` does nothing for a task that is not
  in the list, and the store holds only the 120 newest works (or nothing before the Create screen loaded). To
  keep "Again" from doing nothing in that case, `again` recalls only when the store has the task; otherwise it
  sets the prompt and selects, exactly as before. The full form is not filled in that case.
- **Library "Again" on a picture made from another picture that has a prompt** (an extension with words) used
  to put that prompt into the form; now, when its task is in the store, it changes nothing in the form, as the
  Definition of Done demands. A visible change of behaviour.
- A work with no task is listed in the store under its own id (`fromWorks`: `work.task ?? work.id`), so it
  could be recalled too; the task file says it keeps today's behaviour, and it does.
- A failed request is reported in `submitError` even when the answer is stale. A stale or inactive answer is
  decided by a counter of `recall` calls plus `activeTask`; a `recall` of a task that is not in the list does
  not advance the counter.
- A click on a task that is not `create` does advance the counter, so a pending answer of an earlier click is
  not applied afterwards.
- `Work.operation` and `Work.origin.place` are typed `string`, as the Rust structs have them (`String`), not as
  the narrower unions of `WorkSummary`.
- `createLogic.ts` now imports the type `TaskView` from `createStore.ts`, which imports values from
  `createLogic.ts`: the import is type-only and is erased at build time.
- Serena: the folder `_ab/L1-f` is not among Serena's configured workspaces. Per-file calls worked and all code
  edits were made with Serena; a directory-wide `find_symbol` was refused, so the Rust struct `Timings` was
  found with Grep. The import lines at the top of `createStore.ts`, `createLogic.ts`, `Panel.tsx` and the whole
  of `lib/art.ts`, plus `tests/createLogic.test.ts` (style), were read with Read, because the symbol tools do
  not show import lines. The new test file was written with Write and corrected twice with Edit, not Serena.

## Changelog line

### Changed

- **A past generation fills the Create form.** A click on a generation in the left list of Create, and "Again"
  in the Library, put its prompt, model, aspect, number of pictures and steps back into the form; the seed stays
  as it was, and a picture made from another picture changes nothing.
