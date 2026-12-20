# Next catalogue

The 0.0.2 candidate was promoted to `../components-src/models.json` for catalogue 10. The checked-in candidate is a snapshot, not a second distribution channel. The app reads only the signed pair under `docs/components/1/`.

For the next iteration, start from the latest source table, test the candidate against the current engine definitions with `buildCatalogue` in a temporary directory, then follow the [publication steps](../components-src/README.md). Do not edit the signed files by hand.
