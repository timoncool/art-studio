# Next catalogue — unsigned candidate

This is the next models table, **not** an installed catalogue. It includes seven additional GGUF choices and four optional speed adapters; the existing projection files are optional outside vision tasks. Do not point the app or the updater at this directory.

To validate the candidate, stage this models.json with the current components-src/engines.json in a temporary source directory and call buildCatalogue(output, { sourceDirectory }) from scripts/build-components-catalogue.mjs. The Rust draft_quantizations test also loads this candidate with the released engine definitions. Verify all missing files with the publication workflow, then promote the table and its signed result together. Keep the released components-src/ table reproducible independently.
