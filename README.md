# Art Studio

A desktop studio for creating and editing images on your own computer. In development; nothing is released yet.

- How it is built: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Rules of the code: [AGENTS.md](AGENTS.md)
- What is decided: [docs/DECISIONS.md](docs/DECISIONS.md)
- Where copied code comes from: [docs/SOURCES.md](docs/SOURCES.md)
- Driving the studio through MCP: [docs/mcp-skill.md](docs/mcp-skill.md)

## Going back to an earlier version

Before an update changes the library index, the studio copies it beside itself as `library.db.schema-N.bak` (in the
data folder, in its `data` subfolder) and never deletes the copy. To go back: close the studio, install the earlier
version, delete `library.db` and the `library.db-wal` and `library.db-shm` files beside it, and rename the copy to
`library.db`. The pictures and their records are not touched by an update. The same text is in the studio's help (F1).

## Build

```bash
cargo build -p art-server
cargo test --workspace
cd frontend && npm ci && npm run build
```

Run the service on a data folder of your choice:

```bash
ART_STUDIO_ROOT=<folder> ART_STUDIO_PORT=8798 STUDIO_TELEMETRY=0 target/debug/art-server
```
