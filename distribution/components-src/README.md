# Updating Art components without shipping the application

The installed application reads one signed manifest. Change the two source tables here, not
the signed files in `docs/components/1`. Only the publisher advances the sequence and date.
No application version bump, installer, or release tag is involved in a catalogue refresh.

## What goes where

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
   signs and checks the pair with the client. This runs verifier tests, not an app distribution build.
   The transaction fixtures use a separate test signer. Keep credentials out of the repository.
3. Run `node --test scripts/*.test.mjs`, `./scripts/test-components-publish-transaction.ps1`
   and `cargo test --workspace --locked`. The source reproduction test expects the finalized
   signed document to reflect both tables. On an existing client refresh Models, confirm
   the install plan, install, restart if required, exercise generation, then check rollback.
4. Publish the tables and matching signed pair together on main. For corrections publish a
   higher sequence, retaining history. An unknown protocol, new executable adapter, new
   recipe semantics, or a new kind of UI control still requires client support; never bypass
   signature or compatibility checks. The catalogue does not execute downloaded scripts.
