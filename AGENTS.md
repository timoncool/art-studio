# Art Studio guidelines

Art Studio is a desktop studio for creating and editing images on the user's own computer: a Tauri 2 shell, one
Rust/axum service (`crates/art-server`) that runs inside the shell's process, image engines behind one contract
(`crates/art-engine-api`), and a React 19 + Vite + Tailwind 4 window (`frontend/`). Program id `art`, service port
8798, environment variables `ART_STUDIO_*`.

Read before changing anything: `docs/ARCHITECTURE.md` (subsystems, the engine contract, data on disk),
`docs/DECISIONS.md` (what is decided and why), `docs/SOURCES.md` (where copied code comes from), and
`../CONTRACT.md` of the studios (what every program does the same way).

## Stack

- Rust stable (MSVC on Windows), axum 0.8, Tauri 2, React 19, Vite 8, Tailwind 4, i18next, zustand, vitest.
  Do not add Python or Node.js to the runtime path: Node builds the window, nothing of the shipped app needs it.
- One service crate. A subsystem is `name.rs` + `name/`: the file is its facade (`pub(crate) use` of chosen
  operations and types), its child modules are private. A neighbour calls the facade, never a child module.
  Separate crates exist only for the engine contract and the engine adapters.
- The program knows an engine only through `art-engine-api`. Nothing outside an adapter crate names an engine's
  library, its file formats or its parameters. A new engine is a new adapter crate and one line in
  `crates/art-server/src/engines/registry.rs`; the window, the queue and the MCP tools do not change.
- One owner of the graphics card. A heavy model is loaded only through `engines::host`, after the arbiter gave it
  a budget. No subsystem loads a model on its own.
- The model stack (families, quantizations, helper models) is fixed in `docs/DECISIONS.md`. Do not swap a model,
  a quantization or an engine; a proposal goes to the maintainer.
- Icons come from `lucide-react`. Do not hand-draw SVG paths.

## Code

- No silent fallbacks: no swallowed errors, no empty `catch`, no `?? []`, no "try X, then Y", no substituted
  model, engine, quantization or size. What breaks returns an error with a code and details; the window shows it
  in its language as "what happened, what to do".
- A request field the model cannot honour is refused, never ignored (`art_engine_api::validate`).
- Nothing is overwritten: every result is a new work or a new layer, a source file is never rewritten, files are
  written atomically (`platform::fs::write_atomic`), deletion goes to the system trash.
- Keys of providers never reach API answers, logs, MCP, projects or commits.
- Comments say only what the code cannot: a non-obvious invariant, in English. No change history, no restating
  the code, no comments in CSS. No emoji in code and logs: `[OK]`, `[ERROR]`.
- Every route of `build_router` (`crates/art-server/src/app/router.rs`) has an MCP tool and every tool has a
  route: the test in `app/tools/tests.rs` fails otherwise. Add the tool in the commit that adds the route, and
  name it in `docs/mcp-skill.md`.
- Every file the app downloads is one entry of `manifest()` in `crates/art-server/src/setup.rs` with its URL at a
  revision, exact size and SHA-256.
- The microphone is turned on only by a person's button. No tool and no agent path starts recording.

## Interface text and look

- No string a user reads is written in a `.tsx` file. Every text goes through `t("key")` and the key exists in
  all six files of `frontend/src/locales`: `en`, `ru`, `zh`, `es`, `fr`, `pt`. Server messages are Fluent files of
  the same six languages (`crates/art-server/locales`). Translations are real translations.
- Colours, radii and fonts are the tokens of `frontend/src/index.css`; no literal colour in a component.
  `accent` is for text, icons, borders and translucent fills; a solid fill under `on-accent` text is
  `accent-fill`. The five rainbow bands of the icon (`band-1` .. `band-5`, `--rainbow`) are for the brand moments
  only: the progress of a creation, the grain a preview appears from, the mark. One accent per screen.
- Dates and numbers are formatted with the interface language.

## Build and check

```bash
cargo build -p art-server                 # the service
cargo test --workspace                    # the Rust gate, must pass
cd frontend && npm ci
npm run build                             # the window gate: tsc -b and vite build
npm run lint
npm test
cd ../desktop/src-tauri && cargo check    # the shell
```

- Stop a running `art-server.exe` before rebuilding it: Windows keeps the `.exe` locked, the link fails with
  `os error 5` and cargo still prints `Finished` with the old binary. Check the modification time of the new file.
- Run the service for a manual check with `ART_STUDIO_ROOT=<folder>`, `ART_STUDIO_PORT=<port>` and
  `STUDIO_TELEMETRY=0`. It serves the window from `<folder>/frontend/dist`.
- The test engine (`art-engine-mock`) is registered in debug builds and under `ART_STUDIO_MOCK_ENGINE=1`: every
  screen and every tool is developed and checked on it before a real engine is involved. It is never offered to
  a user of a release build.
- A feature is done when it is checked end to end: the route, the MCP tool and the window, on the running
  service. A green compiler is not a check of behaviour.
- `Cargo.lock`, `desktop/src-tauri/Cargo.lock` and `frontend/package-lock.json` are committed and change only
  together with a dependency change.
- The registered Studio Hub id is `art`. See `crates/art-server/src/app/hub.rs` for the offline and telemetry
  switches. Use a local test endpoint for synthetic reports; do not file test issues on the live hub.

## Changelog and commits

- Treat integration and public releases as separate steps. When the owner has requested shipping changes to
  main, commit and push the requested code, tests, catalogue and documentation together without asking again.
  Run requested GitHub builds directly from the existing branch using the studio workflows. Independent
  macOS builds need not wait for the local build queue. Record the commit SHA and Actions run ID.
- Release conditions apply to tagging and publishing the release, not to an already requested main push or
  candidate build. Do not publish a release or close issues before the agreed checks and release verification.

- A change a user can see is written to `CHANGELOG.md` in the same commit, in the Unreleased section:
  `### Added`, `### Changed` or `### Fixed`, each item starting with a bold phrase. Internal work is not listed.
- Commit messages say what changed, in English, without tool or AI signatures.

## Do not commit

- Model weights, engines and libraries (`models/`, `*.dll`, `*.so`, `*.dylib`), projects, caches, test media.
- API keys, proxy credentials and signing keys, in any file.
- Local agent notes and handoff files.
