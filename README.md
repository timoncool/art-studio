<div align="center">

<img src="frontend/public/favicon.png" alt="" width="96" height="96" />

# Art Studio

**English** · [Русский](README.ru.md) · [简体中文](README.zh.md) · [Español](README.es.md) · [Français](README.fr.md) · [Português](README.pt.md)

**Create and edit images with open AI models on your own computer — FLUX.3 Image Klein, Qwen-Image 2.1, Krea 2 Turbo, Ideogram 4.0, Fibo 2.0 and MiniMax H3-Image in one native app. No Python, no cloud, no subscription.**

[![Release](https://img.shields.io/github/v/release/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/releases/latest)
[![License](https://img.shields.io/github/license/timoncool/art-studio?style=flat-square)](LICENSE)
[![Stars](https://img.shields.io/github/stars/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/timoncool/art-studio?style=flat-square)](https://github.com/timoncool/art-studio/commits/main)
[![CI](https://img.shields.io/github/actions/workflow/status/timoncool/art-studio/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/timoncool/art-studio/actions/workflows/ci.yml)
[![Status](https://img.shields.io/badge/status-beta_0.0.1-3b82f6?style=flat-square)](#status)

</div>

> **Public beta (0.0.1).** Download installers for Windows, Linux and macOS on the [Releases](https://github.com/timoncool/art-studio/releases/latest) page. Engine builds and model catalogues update independently from the app.

![Art Studio — creating a picture](docs/screenshots/wip-create.jpg)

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

**In beta 0.0.1:**

- **First run** — detects the graphics card, recommends a model set for it and downloads missing files with resume and SHA-256 verification.
- **Creating** — prompt, model and size, live step previews, variations, presets, styles, LoRA stacks and reference images; FLUX.3 Image Klein and Krea 2 Turbo verified on RTX 4090.
- **Canvas & editing** — layered editor with OpenRaster import/export, canvas extend, region redraw with quality checks, editable text layers and masks, colour adjustments, upscale (Fast/Detail/Huge) and pose presets.
- **Library** — prompt and expression search, dominant color palette filter, exact duplicate groups, saved searches, seeded random paging, batch actions and trash undo.
- **Comparison grids** — compare prompts, models, LoRA strengths, seeds and sizes on up to three axes and save the grid as an image.
- **Models & catalogs** — six curated model sets with VRAM fit estimates and one-click install, plus live browsing across Civitai, Hugging Face, CivArchive, ModelScope and OpenModelDB.
- **Engine & independent updates** — signed `stable-diffusion.cpp` builds (CUDA 12, Vulkan, CPU) and model catalogues update independently from the app, with engine version hold and rollback.
- **Scenarios, cloud & MCP** — saved scenario definitions, optional cloud providers, and a full MCP interface (`/mcp`) covering every service route.
- **Six interface languages** — English, Russian, Chinese, Spanish, French, Portuguese.

**In the works:** live vision segmentation/depth models (currently debug CPU fixture), standalone LoRA training on your own GPU, macOS Metal engine builds, and extended plugin ecosystem.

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
| Component | Need | Files (direct links) | Size | Put it in |
|---|---|---|---|---|
| Qwen-Image 2.1 Turbo Q4_K_S | optional | [qwen-image-2.1-turbo-Q4_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q4_K_S.gguf) → `models\image\qwen-image-2.1-turbo-Q4_K_S.gguf` | 3.9 GB | as is, to the path after the arrow |
| Qwen-Image 2.1 Turbo Q4_K_M | optional | [qwen-image-2.1-turbo-Q4_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q4_K_M.gguf) → `models\image\qwen-image-2.1-turbo-Q4_K_M.gguf` | 4.2 GB | as is, to the path after the arrow |
| Qwen-Image 2.1 Turbo Q5_K_S | optional | [qwen-image-2.1-turbo-Q5_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q5_K_S.gguf) → `models\image\qwen-image-2.1-turbo-Q5_K_S.gguf` | 4.5 GB | as is, to the path after the arrow |
| Qwen-Image 2.1 Turbo Q5_K_M | optional | [qwen-image-2.1-turbo-Q5_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q5_K_M.gguf) → `models\image\qwen-image-2.1-turbo-Q5_K_M.gguf` | 5.4 GB | as is, to the path after the arrow |
| Qwen-Image 2.1 Turbo Q6_K | optional | [qwen-image-2.1-turbo-Q6_K.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q6_K.gguf) → `models\image\qwen-image-2.1-turbo-Q6_K.gguf` | 6.3 GB | as is, to the path after the arrow |
| Qwen-Image 2.1 Turbo Q8_0 | optional | [qwen-image-2.1-turbo-Q8_0.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/bd53e520a64472adaff780da0b2f2d7eb1605e30/qwen-image-2.1-turbo-Q8_0.gguf) → `models\image\qwen-image-2.1-turbo-Q8_0.gguf` | 7.6 GB | as is, to the path after the arrow |
| Qwen-Image 2.1 Q4_K_S | optional | [qwen-image-2.1-Q4_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q4_K_S.gguf) → `models\image\qwen-image-2.1-Q4_K_S.gguf` | 3.9 GB | as is, to the path after the arrow |
| Qwen-Image 2.1 Q4_K_M | optional | [qwen-image-2.1-Q4_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q4_K_M.gguf) → `models\image\qwen-image-2.1-Q4_K_M.gguf` | 4.2 GB | as is, to the path after the arrow |
| Qwen-Image 2.1 Q5_K_S | optional | [qwen-image-2.1-Q5_K_S.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q5_K_S.gguf) → `models\image\qwen-image-2.1-Q5_K_S.gguf` | 4.5 GB | as is, to the path after the arrow |
| Qwen-Image 2.1 Q5_K_M | optional | [qwen-image-2.1-Q5_K_M.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q5_K_M.gguf) → `models\image\qwen-image-2.1-Q5_K_M.gguf` | 5.4 GB | as is, to the path after the arrow |
| Qwen-Image 2.1 Q6_K | optional | [qwen-image-2.1-Q6_K.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q6_K.gguf) → `models\image\qwen-image-2.1-Q6_K.gguf` | 6.3 GB | as is, to the path after the arrow |
| Qwen-Image 2.1 Q8_0 | optional | [qwen-image-2.1-Q8_0.gguf](https://huggingface.co/unsloth/Qwen-Image-2.1-GGUF/resolve/2c31ccd392b367a6637841a143813320a02dff55/qwen-image-2.1-Q8_0.gguf) → `models\image\qwen-image-2.1-Q8_0.gguf` | 7.6 GB | as is, to the path after the arrow |
| FLUX.3 Image Klein Q4_K_M | optional | [flux-3-image-klein-Q4_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q4_K_M.gguf) → `models\image\flux-3-image-klein-Q4_K_M.gguf` | 3.7 GB | as is, to the path after the arrow |
| FLUX.3 Image Klein UD-Q4_K_XL | optional | [flux-3-image-klein-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-UD-Q4_K_XL.gguf) → `models\image\flux-3-image-klein-UD-Q4_K_XL.gguf` | 3.9 GB | as is, to the path after the arrow |
| FLUX.3 Image Klein Q5_K_M | optional | [flux-3-image-klein-Q5_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q5_K_M.gguf) → `models\image\flux-3-image-klein-Q5_K_M.gguf` | 4.2 GB | as is, to the path after the arrow |
| FLUX.3 Image Klein UD-Q5_K_XL | optional | [flux-3-image-klein-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-UD-Q5_K_XL.gguf) → `models\image\flux-3-image-klein-UD-Q5_K_XL.gguf` | 4.5 GB | as is, to the path after the arrow |
| FLUX.3 Image Klein Q6_K | optional | [flux-3-image-klein-Q6_K.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q6_K.gguf) → `models\image\flux-3-image-klein-Q6_K.gguf` | 4.8 GB | as is, to the path after the arrow |
| FLUX.3 Image Klein Q8_0 | optional | [flux-3-image-klein-Q8_0.gguf](https://huggingface.co/unsloth/flux-3-image-klein-GGUF/resolve/12ef13ce920d53f45fe805093910c899668b9e76/flux-3-image-klein-Q8_0.gguf) → `models\image\flux-3-image-klein-Q8_0.gguf` | 6.1 GB | as is, to the path after the arrow |
| FLUX.3 Image Klein Base Q4_K_M | optional | [flux-3-image-klein-base-Q4_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q4_K_M.gguf) → `models\image\flux-3-image-klein-base-Q4_K_M.gguf` | 3.6 GB | as is, to the path after the arrow |
| FLUX.3 Image Klein Base UD-Q4_K_XL | optional | [flux-3-image-klein-base-UD-Q4_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-UD-Q4_K_XL.gguf) → `models\image\flux-3-image-klein-base-UD-Q4_K_XL.gguf` | 3.9 GB | as is, to the path after the arrow |
| FLUX.3 Image Klein Base Q5_K_M | optional | [flux-3-image-klein-base-Q5_K_M.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q5_K_M.gguf) → `models\image\flux-3-image-klein-base-Q5_K_M.gguf` | 4.2 GB | as is, to the path after the arrow |
| FLUX.3 Image Klein Base UD-Q5_K_XL | optional | [flux-3-image-klein-base-UD-Q5_K_XL.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-UD-Q5_K_XL.gguf) → `models\image\flux-3-image-klein-base-UD-Q5_K_XL.gguf` | 4.5 GB | as is, to the path after the arrow |
| FLUX.3 Image Klein Base Q6_K | optional | [flux-3-image-klein-base-Q6_K.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q6_K.gguf) → `models\image\flux-3-image-klein-base-Q6_K.gguf` | 4.8 GB | as is, to the path after the arrow |
| FLUX.3 Image Klein Base Q8_0 | optional | [flux-3-image-klein-base-Q8_0.gguf](https://huggingface.co/unsloth/flux-3-image-klein-base-GGUF/resolve/a3ff60e2493844e2174c4ceab28f4c348c36faf7/flux-3-image-klein-base-Q8_0.gguf) → `models\image\flux-3-image-klein-base-Q8_0.gguf` | 6.1 GB | as is, to the path after the arrow |
| Ideogram 4.0 Q4_0 | optional | [ideogram4-Q4_0.gguf](https://huggingface.co/leejet/ideogram-4-GGUF/resolve/c93c0ac616d3abc7910c9af0bf117244ce3a11c4/ideogram4-Q4_0.gguf) → `models\image\ideogram4-Q4_0.gguf` | 5.6 GB | as is, to the path after the arrow |
| Unconditional model Ideogram 4.0 Q4_0 | optional | [ideogram4_uncond-Q4_0.gguf](https://huggingface.co/leejet/ideogram-4-GGUF/resolve/c93c0ac616d3abc7910c9af0bf117244ce3a11c4/ideogram4_uncond-Q4_0.gguf) → `models\image\ideogram4_uncond-Q4_0.gguf` | 5.6 GB | as is, to the path after the arrow |
| Ideogram 4.0 Q8_0 | optional | [ideogram4-Q8_0.gguf](https://huggingface.co/stduhpf/ideogram-4-gguf/resolve/a680529ff62976da5ed76a344e699d0faa6bcd00/ideogram4-Q8_0.gguf) → `models\image\ideogram4-Q8_0.gguf` | 10.1 GB | as is, to the path after the arrow |
| Unconditional model Ideogram 4.0 Q8_0 | optional | [ideogram4_unconditional-Q8_0.gguf](https://huggingface.co/stduhpf/ideogram-4-gguf/resolve/a680529ff62976da5ed76a344e699d0faa6bcd00/ideogram4_unconditional-Q8_0.gguf) → `models\image\ideogram4_unconditional-Q8_0.gguf` | 10.1 GB | as is, to the path after the arrow |
| Fibo 2.0 Dev Q4_K_M | optional | [fibo2-dev-Q4_K_M.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q4_K_M.gguf) → `models\image\fibo2-dev-Q4_K_M.gguf` | 5.5 GB | as is, to the path after the arrow |
| Fibo 2.0 Dev Q6_K | optional | [fibo2-dev-Q6_K.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q6_K.gguf) → `models\image\fibo2-dev-Q6_K.gguf` | 7.0 GB | as is, to the path after the arrow |
| Fibo 2.0 Dev Q8_0 | optional | [fibo2-dev-Q8_0.gguf](https://huggingface.co/molbal/fibo-2.0-GGUF/resolve/76aecff4a6ca6deaafed22e1919447d67558a575/fibo2-dev-Q8_0.gguf) → `models\image\fibo2-dev-Q8_0.gguf` | 8.9 GB | as is, to the path after the arrow |
| MiniMax H3-Image Q4_K_M | optional | [MiniMax-H3-Image-Pruned-Q4_K_M.gguf](https://huggingface.co/Abiray/MiniMax-H3-Image-GGUF/resolve/fec7ec774db49d0c785bdc2174a488576b7396dd/MiniMax-H3-Image-Pruned-Q4_K_M.gguf) → `models\image\MiniMax-H3-Image-Pruned-Q4_K_M.gguf` | 11.6 GB | as is, to the path after the arrow |
| MiniMax H3-Image Q5_K_M | optional | [MiniMax-H3-Image-Pruned-Q5_K_M.gguf](https://huggingface.co/Abiray/MiniMax-H3-Image-GGUF/resolve/fec7ec774db49d0c785bdc2174a488576b7396dd/MiniMax-H3-Image-Pruned-Q5_K_M.gguf) → `models\image\MiniMax-H3-Image-Pruned-Q5_K_M.gguf` | 14.1 GB | as is, to the path after the arrow |
| MiniMax H3-Image Q8_0 | optional | [minimax_h3_image_pruned-Q8_0.gguf](https://huggingface.co/Hearthscale/MiniMax-H3-Image-GGUF/resolve/2cd99b1e7307385b61def10c5caf0cbbef3aaaa2/minimax_h3_image_pruned-Q8_0.gguf) → `models\image\minimax_h3_image_pruned-Q8_0.gguf` | 21.4 GB | as is, to the path after the arrow |
| Krea 2 Turbo Q4_K_M | optional | [Krea-2-Turbo-Q4_K_M.gguf](https://huggingface.co/realrebelai/KREA-2_GGUFs/resolve/9721c3ec932c43dff6dbb5793a816d9ad105277f/TURBO/Krea-2-Turbo-Q4_K_M.gguf) → `models\image\krea2-turbo-Q4_K_M.gguf` | 7.2 GB | as is, to the path after the arrow |
| LoRA Krea 2 identity edit | optional | [krea2_identity_edit_v1_2_r128.safetensors](https://huggingface.co/conradlocke/krea2-identity-edit/resolve/89e9e7a09ee2e5c9331e952063d79b1b8a703280/krea2_identity_edit_v1_2_r128.safetensors) → `models\image\krea2-identity-edit-r128.safetensors` | 914 MB | as is, to the path after the arrow |
| Text encoder Qwen3-VL-4B Q4_K_M | optional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q4_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q4_K_M.gguf) → `models\image\qwen3-vl-4b-abliterated-Q4_K_M.gguf` | 2.5 GB | as is, to the path after the arrow |
| Text encoder Qwen3-VL-4B Q5_K_S | optional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_S.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_S.gguf) → `models\image\qwen3-vl-4b-abliterated-Q5_K_S.gguf` | 2.8 GB | as is, to the path after the arrow |
| Text encoder Qwen3-VL-4B Q5_K_M | optional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_M.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q5_K_M.gguf) → `models\image\qwen3-vl-4b-abliterated-Q5_K_M.gguf` | 2.9 GB | as is, to the path after the arrow |
| Text encoder Qwen3-VL-4B Q6_K | optional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q6_K.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q6_K.gguf) → `models\image\qwen3-vl-4b-abliterated-Q6_K.gguf` | 3.3 GB | as is, to the path after the arrow |
| Text encoder Qwen3-VL-4B Q8_0 | optional | [Huihui-Qwen3-VL-4B-Instruct-abliterated-Q8_0.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/Huihui-Qwen3-VL-4B-Instruct-abliterated-Q8_0.gguf) → `models\image\qwen3-vl-4b-abliterated-Q8_0.gguf` | 4.3 GB | as is, to the path after the arrow |
| Vision projector Qwen3-VL-4B F16 | optional | [mmproj-F16.gguf](https://huggingface.co/noctrex/Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF/resolve/0e204140ef43727fb4ee4d4bbd88c948c64719df/mmproj-F16.gguf) → `models\image\qwen3-vl-4b-abliterated-mmproj-F16.gguf` | 836 MB | as is, to the path after the arrow |
| Text encoder Qwen3-VL-8B Q4_K_M | optional | [Qwen3VL-8B-Instruct-Q4_K_M.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/Qwen3VL-8B-Instruct-Q4_K_M.gguf) → `models\image\Qwen3VL-8B-Instruct-Q4_K_M.gguf` | 5.0 GB | as is, to the path after the arrow |
| Text encoder Qwen3-VL-8B Q8_0 | optional | [Qwen3VL-8B-Instruct-Q8_0.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/Qwen3VL-8B-Instruct-Q8_0.gguf) → `models\image\Qwen3VL-8B-Instruct-Q8_0.gguf` | 8.7 GB | as is, to the path after the arrow |
| Vision projector Qwen3-VL-8B F16 | optional | [mmproj-Qwen3VL-8B-Instruct-F16.gguf](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/mmproj-Qwen3VL-8B-Instruct-F16.gguf) → `models\image\mmproj-Qwen3VL-8B-Instruct-F16.gguf` | 1.2 GB | as is, to the path after the arrow |
| Text encoder Qwen3-VL-32B MiniMax-H3 Q4_K_M | optional | [qwen3vl_32b_minimax_h3-Q4_K_M.gguf](https://huggingface.co/leejet/MiniMax-H3-GGUF/resolve/eee1dd2f05b755b28bd1b785925cbfeebfcba9d9/qwen3vl_32b_minimax_h3-Q4_K_M.gguf) → `models\image\qwen3vl_32b_minimax_h3-Q4_K_M.gguf` | 18.2 GB | as is, to the path after the arrow |
| Picture decoder (VAE) Wan 2.1 | optional | [wan_2.1_vae.safetensors](https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/123acf1cc74bccbb9bfff8ac1ee72edc08c2341d/split_files/vae/wan_2.1_vae.safetensors) → `models\image\wan_2.1_vae.safetensors` | 254 MB | as is, to the path after the arrow |
| Picture decoder (VAE) FLUX.2 | optional | [flux2-vae.safetensors](https://huggingface.co/Comfy-Org/flux2-klein/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/vae/flux2-vae.safetensors) → `models\image\flux2-vae.safetensors` | 336 MB | as is, to the path after the arrow |
| Preview decoder TAEF2 | optional | [taef2.safetensors](https://huggingface.co/madebyollin/taef2/resolve/bd244ebfe4398c84fbf312a2f1c868c676b500e3/taef2.safetensors) → `models\image\taef2.safetensors` | 11 MB | as is, to the path after the arrow |
| Picture decoder (VAE) Qwen-Image 2.1 | optional | [qwen_image_2.1_vae_bf16.safetensors](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/aacf31a6d48e707f352ecba714cee0680da3479b/vae/qwen_image_2.1_vae_bf16.safetensors) → `models\image\qwen_image_2.1_vae_bf16.safetensors` | 676 MB | as is, to the path after the arrow |
| Preview decoder TAEQI2.1 | optional | [taeqi2_1.safetensors](https://huggingface.co/madebyollin/taeqi2_1/resolve/5d62f11fee0068b4df7bd699ddab685e32174010/taeqi2_1.safetensors) → `models\image\taeqi2_1.safetensors` | 31 MB | as is, to the path after the arrow |
| Picture decoder (VAE) MiniMax H3-Image | optional | [minimax_h3_image_vae_fp16.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3-Image/resolve/0bb149f51e3156ed4b90dd45d5620346bfe1df8f/vae/minimax_h3_image_vae_fp16.safetensors) → `models\image\minimax_h3_image_vae_fp16.safetensors` | 1.2 GB | as is, to the path after the arrow |
| Picture engine, CUDA 12 | optional | [sd-4da3dd9-win-cuda12-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-4da3dd9/sd-4da3dd9-win-cuda12-x64.zip) | 188 MB | unzip the files, without subfolders, into `models\engine\sd-cuda12\` |
| CUDA 12 runtime | optional | [nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl](https://files.pythonhosted.org/packages/20/e2/fc9a0e985249d873150276d5afb02e39a66817fedbf1a385724393e505ed/nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl) | 553 MB | take every .dll of the archive into `models\cuda12-runtime\` |
| Picture engine, Vulkan | optional | [sd-4da3dd9-win-vulkan-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-4da3dd9/sd-4da3dd9-win-vulkan-x64.zip) | 29 MB | unzip the files, without subfolders, into `models\engine\sd-vulkan\` |
| Picture engine, CPU | optional | [sd-4da3dd9-win-cpu-x64.zip](https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-4da3dd9/sd-4da3dd9-win-cpu-x64.zip) | 16 MB | unzip the files, without subfolders, into `models\engine\sd-cpu\` |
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
