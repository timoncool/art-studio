<div align="center">

<img src="frontend/public/favicon.png" alt="" width="96" height="96" />

# Art Studio

**English** · [Русский](README.ru.md) · [简体中文](README.zh.md) · [Español](README.es.md) · [Français](README.fr.md) · [Português](README.pt.md)

**Create and edit images with open AI models on your own computer — FLUX.3 Image Klein, Qwen-Image 2.1, Krea 2 Turbo, Ideogram 4.0, Fibo 2.0 and MiniMax H3-Image in one native app. No Python, no cloud, no subscription.**

[![License](https://img.shields.io/github/license/timoncool/art-studio?style=flat-square)](LICENSE)
[![Stars](https://img.shields.io/github/stars/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/commits/main)
[![CI](https://img.shields.io/github/actions/workflow/status/timoncool/art-studio/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/timoncool/art-studio/actions/workflows/ci.yml)
[![Status](https://img.shields.io/badge/status-work_in_progress-f59e0b?style=flat-square)](#status)

![Art Studio — creating a picture](docs/screenshots/wip-create.jpg)

</div>

> **Work in progress.** Art Studio is not finished: it is being built in the open, nothing is released yet, and the
> code changes every day. Do not use it for real work until the first release. The screenshots are of the
> development build (its window in Russian); the release ones come with the release.

## What it is

**Art Studio** is a desktop studio for making pictures with the newest open image models on your own graphics card:
write what you want, pick a model, and get the picture in a feed you can compare, refine and keep. Models, LoRA and
the engine are downloaded by the app itself, with a memory plan that says before the run whether a model fits your
card.

It is a **fully native app**: a Rust service and a React window in Tauri, the
[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) engine inside the process on CUDA or Vulkan.
It belongs to the same family as [YuE2 Studio](https://github.com/timoncool/YuE2-Studio) and
[Speech Studio](https://github.com/timoncool/speech-studio): the same window conventions, the same MCP for agents,
models shared between the studios instead of downloaded twice.

## For AI agents

While Art Studio runs it serves MCP at `http://127.0.0.1:8798/mcp`: an agent such as Claude Code, Claude Desktop,
Cursor or Codex does what the window does, through the same code — makes pictures, browses and installs models,
builds comparison grids, reads the library and the queue.

```bash
claude mcp add --transport http art-studio http://127.0.0.1:8798/mcp
```

Other clients: `{ "mcpServers": { "art-studio": { "type": "streamable-http", "url": "http://127.0.0.1:8798/mcp" } } }`.
The skill the server serves is [docs/mcp-skill.md](docs/mcp-skill.md); start with the tool `studio_status`.

## Status

**Works in the development build today** (checked on the live window):

- **First run** — the app finds the graphics card, recommends a model set for it and downloads the missing files
  with resume and checksums, up to the first picture.
- **Creating** — a prompt, a model and a size, results in a feed; FLUX.3 Image Klein and Krea 2 Turbo checked on
  an RTX 4090.
- **Comparison grids** — compare prompts, models, LoRA strengths, seeds and sizes on up to three axes, save the grid
  as a picture.
- **Models** — six model sets with memory needs per card, one-click install of a set, a model browser over Civitai
  and Hugging Face with cards and examples, LoRA.
- **Engine** — stable-diffusion.cpp builds for CUDA 12 and Vulkan, updated from a signed catalogue without
  releasing the app.
- **MCP** — every route of the service is a tool of the agent.
- **Six interface languages** — English, Russian, Chinese, Spanish, French, Portuguese.

**In the works**, by stages of the plan: editing on the open picture (layers, selection by click or word, fill and
remove, extend the frame, text, colour), upscaling and detailing, control by pose, depth and lines, the library with
search by meaning, cloud models as an option, pipelines and batches, LoRA training on your own card, plugins and an
open API, Linux and macOS builds.

## Model sets

| Set | What it is for | Card memory |
|---|---|---|
| FLUX.3 Image Klein | light: fast pictures and editing by references | from 8 GB (4 GB with swapping), CPU too |
| Qwen-Image 2.1 | main: Turbo for speed, the full model for quality | from 12 GB (8 GB with swapping) |
| Krea 2 Turbo | photographs | from 12 GB |
| Ideogram 4.0 | text in pictures | from 12 GB |
| Fibo 2.0 | composition from a structured prompt | from 12 GB |
| MiniMax H3-Image | the top quality | from 24 GB |

Each model's licence is shown in the app before the download.

## Manual Windows component downloads

The paths below are relative to the Art Studio data folder. On Windows it is the folder next to the executable when writable, or `%LOCALAPPDATA%\Art Studio` otherwise. A portable copy always uses the folder next to the executable. If set, `ART_STUDIO_ROOT` specifies the data folder.

<!-- downloads:start -->
<!-- downloads:end -->

## Build from source

Windows 10/11 x64, Rust stable (MSVC), Node.js 24.

```bash
cargo build -p art-server
cargo test --workspace
cd frontend && npm ci && npm run build
```

Run the service on a data folder of your choice and open `http://127.0.0.1:8798/`:

```bash
ART_STUDIO_ROOT=<folder> ART_STUDIO_PORT=8798 STUDIO_TELEMETRY=0 target/debug/art-server
```

The desktop shell: `cargo build --manifest-path desktop/src-tauri/Cargo.toml`. The full gate is in
[AGENTS.md](AGENTS.md); CI runs it on every push.

## How it works

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — how it is built: the service, the engine contract and its adapters,
  the window.
- [docs/DECISIONS.md](docs/DECISIONS.md) — what is decided and why.
- [docs/SOURCES.md](docs/SOURCES.md) — where every copied piece of code comes from.
- [AGENTS.md](AGENTS.md) — the rules of the code.

Before an update changes the library index, the studio copies it beside itself as `library.db.schema-N.bak` and never
deletes the copy. To go back: close the studio, install the earlier version, delete `library.db`, `library.db-wal`
and `library.db-shm`, and rename the copy to `library.db`. The pictures and their records are not touched by an
update.

## Other Projects by [@timoncool](https://github.com/timoncool)

| Project | Description |
|---------|-------------|
| [YuE2 Studio](https://github.com/timoncool/YuE2-Studio) | Full songs with an editable score on your own GPU |
| [Speech Studio](https://github.com/timoncool/speech-studio) | Offline voicing and transcription with cloned voices |
| [Dub Studio](https://github.com/timoncool/dub-studio) | Dub a video into another language with the speakers' own voices |
| [ACE-Step Studio](https://github.com/timoncool/ACE-Step-Studio) | AI music studio — songs, vocals, covers, videos |
| [MiniMax Music3 Studio](https://github.com/timoncool/MiniMax-Music3-Studio) | Full-length tracks with MiniMax Music 3 |
| [VideoSOS](https://github.com/timoncool/videosos) | AI video production |
| [civitai-mcp-ultimate](https://github.com/timoncool/civitai-mcp-ultimate) | Civitai API as an MCP server |

## Authors

- **Nerual Dreming** — [Telegram](https://t.me/nerual_dreming) | [neuro-cartel.com](https://neuro-cartel.com) | [ArtGeneration.me](https://artgeneration.me)

## Acknowledgements

- [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) by leejet — the engine, through our fork.
- The model authors: Black Forest Labs (FLUX.3 Image Klein), Qwen (Qwen-Image 2.1), Krea (Krea 2), Ideogram
  (Ideogram 4.0), Bria (Fibo 2.0), MiniMax (H3-Image).
- [ONNX Runtime](https://github.com/microsoft/onnxruntime), [Tauri](https://tauri.app), [React](https://react.dev),
  [cosmic-text](https://github.com/pop-os/cosmic-text), the [Onest](https://fonts.google.com/specimen/Onest) font.
- [Civitai](https://civitai.com) and [Hugging Face](https://huggingface.co) for the model catalogues.
- Every borrowed piece of code with its commit: [docs/SOURCES.md](docs/SOURCES.md).

## Support the Author

I build open-source software and do AI research. Most of what I create is free and available to everyone. Your donations help me keep creating without worrying about where the next meal comes from =)

<!-- donate:start -->
<p>
<a href="https://app.lava.top/timoncool"><img src=".github/donate/en-lava-button-7bb523e7.svg" alt="From any country, including China. One-time donation · Monthly support. Visa · Mastercard · Apple Pay · PayPal · JCB · Diners Club · Discover · PIX · SEPA · iDEAL / Wero · Bancontact · MB WAY · Mir · SBP" width="450"></a>&nbsp;&nbsp;<a href="https://boosty.to/neuro_art"><img src=".github/donate/en-boosty-button-024a53dd.svg" alt="From Russia, Belarus or CIS. Monthly subscription. Visa / Mastercard from any country (USD, EUR) · Russian cards (Mir) · SBP · SberPay" width="370"></a>
</p>
<p>
<a href="DONATE.md"><b>All the ways to support, with instructions</b></a> · <a href="https://timoncool.github.io/YuE2-Studio/donate.html">on the site</a>
</p>
<!-- donate:end -->

## License

[MIT](LICENSE). The models are under their own licences, shown in the app before each download.
