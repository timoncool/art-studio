# Updating Art components without shipping the application

The installed application reads one signed manifest. Change the source tables here, not
the signed files in `docs/components/1`. Only the publisher advances the sequence and date.
No application version bump, installer, or release tag is involved in a catalogue refresh.

## What goes where

- **miniPaint** (optional): `minipaint.json` contains one object with `version` (three numeric
  parts), `commit` (40 lowercase hex characters from viliusle/miniPaint) and `files`. Every
  file is `{ "path": "...", "bytes": 123, "sha256": "..." }`; measure exact upstream bytes,
  not a checkout with platform line endings. Include `index.html`, `dist/bundle.js`,
  `MIT-LICENSE.txt` and all required assets under `dist/` and `images/`. No URL, destination
  override, arbitrary archive, or code in the models table. The service constructs the URL
  from the fixed upstream repository, the signed commit and the relative path.
  The generator keeps the previous signed miniPaint section if the optional source is absent.
  Only versions newer than the built-in pins are offered. A partial or damaged candidate does
  not replace the built-in installation; the latter can still be opened offline when installed.
  Verify the embedded editor's layer insertion, history, theme, language and PNG export against
  the new build before publishing. An incompatible bridge still needs application changes.

- **Engine**: prepend the actual revision reported by `sd_commit()` to
  `engines.json → engines.sdcpp.releases`. Keep previous revisions in order, even if withdrawn.
  Use an unambiguous revision and the actual ABI: `sdcpp-c-1` and `sdcpp-c-2` register the log
  callback with two arguments; `sdcpp-c-3` adds the output-thread flag. Never relabel an old ABI.
  Test exported symbols, load the archive on the target host and verify devices and inference.
  Include the backend modules, private ggml libraries, runtime files, archive size/hash, marker and
  pinned URLs. Reference separately distributed dependencies via `needs` and `runtimes`.
  New runtime contents require new IDs. A CUDA-only release must not remove working Vulkan,
  CPU, Linux or Metal builds. The app can restart to replace a mapped DLL; that is not an app update.
- **Models and fine-tunes**: add immutable file pins to `models.json → files`, never executable
  files. Connect them through `families[].slots` and `variants[].files`, including applicable
  text encoders, vision projectors, connectors, tokenizer JSON, VAE/TAE alternatives,
  unconditional weights and LoRAs. Use `replaces` for earlier file identities.
  Give each new family a matching schema-1 recipe (`spec.id` = family ID), tested capabilities
  in `verified`, and a `min_release` if it depends on a newer engine. Keep defaults, sampler,
  scheduler, sigmas, memory, quantizations and dimensions consistent with the tested recipe.
  Add the family to a set. Provide unique base aliases for discovery and correct access/licence terms.
- **Optional files**: reference a pinned file in a family as
  `"extras": [{"file":"my-lora","default":false}]`. It is searchable and can be installed
  individually, without changing the default download. Use `lora_markers` for matching.
- **Categories**: give a set a stable new `role` and e.g.
  `"category_labels":{"en":"Illustration","ru":"Иллюстрация"}`. The Recommended tab
  derives its filters from the current catalogue and indexes all translations.
- **Presets**: e.g. `"presets":[{"name":"Draft","steps":4,"guidance":1,"sampler":"euler"}]`
  on a family. The supported overrides are steps, guidance, sampler and scheduler. They
  are applied to a usable installed model on demand. Unsupported sampling choices are disabled.

## Verification and publication

1. Start with a fresh output path: `node scripts/build-components-catalogue.mjs draft.json`.
   Compare with the signed document; never commit the draft. Run the adapter export and
   archive checks in `scripts/` against the real candidate binaries, not just their filenames.
2. On Windows run `./scripts/publish-components.ps1` with the owner's configured signer.
   It checks HEAD and both live sources, fetches changed assets, verifies sizes and hashes,
   signs and checks the pair with the client. For a models-only update you can use
   `-PinnedModelMetadata` instead of fetching all quantizations. This requires immutable
   Hugging Face revisions and verifies the path, size and SHA-256 with both the LFS index
   and the download endpoint. It rejects other sources and executable components. The
   client still hashes each downloaded file before installation. This checks distribution
   metadata, not generation quality on each variant. This runs verifier tests, not an app distribution build.
   The transaction fixtures use a separate test signer. Keep credentials out of the repository.
3. Run `node --test scripts/*.test.mjs`, `./scripts/test-components-publish-transaction.ps1`
   and `cargo test --workspace --locked`. The source reproduction test expects the finalized
   signed document to reflect both tables. On an existing client refresh Models, confirm
   the install plan, install, restart if required, exercise generation, then check rollback.
4. Publish the tables and matching signed pair together on main. For corrections publish a
   higher sequence, retaining history. An unknown protocol, new executable adapter, new
   recipe semantics, or a new kind of UI control still requires client support; never bypass
   signature or compatibility checks. The catalogue does not execute downloaded scripts.
