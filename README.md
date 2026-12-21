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
[![Status](https://img.shields.io/badge/status-1.0.0-3b82f6?style=flat-square)](#status)

</div>

> **[Art Studio 1.0.0](CHANGELOG.md)** Download installers for Windows, Linux and macOS on the [Releases](https://github.com/timoncool/art-studio/releases/latest) page. Engine builds and model catalogues update independently from the app.

**Mac (Apple silicon, macOS 13+).** Open the DMG, drag Art Studio to Applications and launch it there. For local generation, download the suggested files in the app. No separate Metal installer is needed.

**[Website](https://timoncool.github.io/art-studio/)** · **[Download](https://github.com/timoncool/art-studio/releases/latest)**

![Art Studio — creating a picture](docs/screenshots/en-01-create.webp)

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

> **WIP (Work in Progress) / Beta**
>
> The project is still a work in progress. A lot of things aren’t done yet, and a lot of things are still in weird or inconvenient places. Give it time, it’s going to be great. It just takes time to make an app this big and complicated easy to use.

## For AI agents

While Art Studio runs it serves MCP at `http://127.0.0.1:8798/mcp`: an agent such as Claude Code, Claude Desktop,
Cursor or Codex does what the window does, through the same code — makes pictures, browses and installs models,
builds comparison grids, reads the library and the queue.

```bash
claude mcp add --transport http art-studio http://127.0.0.1:8798/mcp
```

Other clients: `{ "mcpServers": { "art-studio": { "type": "streamable-http", "url": "http://127.0.0.1:8798/mcp" } } }`.
The skill the server serves is [docs/mcp-skill.md](docs/mcp-skill.md); start with the tool `studio_status`.

Ask the assistant to find pixel art LoRAs on Civitai and Hugging Face, compare download counts and show examples. Before downloading, check which base model the LoRA was trained for.

**Local HTTP API.** Other applications can use Art Studio without an AI assistant. Check `GET /health` for `app: "art-studio"` and `status: "ok"`, then call `GET /models`. At `http://127.0.0.1:8798/api/openapi.json` you’ll find routes, methods, parameters and request body schemas. For generation and editing, use MCP `tools/list` for argument schemas and `image_plan` to check a recipe before submitting it.

## Status

**In Art Studio 1.0.0**

- **First run** — detects the graphics card, recommends a model set for it and downloads missing files with resume and SHA-256 verification.
- **Creating** — prompt, model and size, live step previews, variations, presets, styles, LoRA stacks and reference images; FLUX.3 Image Klein, Qwen-Image 2.1 Turbo, MiniMax H3-Image and Krea 2 Turbo verified on RTX 4090.
- **Canvas & editing** — Paint a mask or click to select an object. Replace it, refine details or extend the background. Adjust steps, working resolution and padding around the mask. Accept the result as a layer or restore the mask without generating again.
- **Library** — Variations of a prompt form a stack. Find images by words, colors or flags, compare two with a slider, or bring a recipe back to the canvas. Export a date range or folder as originals, PNG, WebP or JPEG. Originals are stored losslessly as HTJ2K (`.jph`).
- **Comparison grids** — compare prompts, models, LoRA strengths, seeds and sizes on up to three axes and save the grid as an image.
- **Models & catalogs** — Check the publication date, file size and memory estimate before choosing a variant. Browse curated sets or search Civitai, Hugging Face, CivArchive, ModelScope and OpenModelDB.
- **Engine & independent updates** — CUDA, Vulkan, Metal and CPU engines and the model catalog update separately from the app. Choose the device and how long to keep a model in memory in Settings.
- **Optional cloud generation** — Route creation and editing to OpenRouter independently. The available controls depend on the model. When editing a selection, the studio preserves pixels outside the mask and its feathered edge.
- **Generation sounds** · **Settings → Language and look → Notification sounds** — Orbit plays a different sound when a job is submitted, finishes or fails. Sounds are on by default. Adjust the volume, choose your own file for each event or turn sounds off.
- **In development** — Training, Scenarios, Plugins and Animations are preview pages, not working tools.
- **Six interface languages** — English, Russian, Chinese, Spanish, French, Portuguese.


## Screenshots

Library — every picture with its recipe, colour and prompt search:

![Library — every picture with its recipe, colour and prompt search](docs/screenshots/en-04-library.webp)

Canvas — layers, masks, region redraw and upscale:

![Canvas — layers, masks, region redraw and upscale](docs/screenshots/en-05-canvas.webp)

**[Smart library](https://timoncool.github.io/art-studio/#library)** — Enable automatic tags to find pictures by subject. Filter by colour, open a stack of variations and compare two images with the slider.

**[Community models and LoRAs](https://timoncool.github.io/art-studio/#community)** — Search Civitai and Hugging Face inside the studio. Compare examples, check the base model and add a LoRA to your generation.

![Community models and LoRAs](docs/screenshots/en-community.jpg)

[Explore all the screenshots](https://timoncool.github.io/art-studio/#screenshots) · [Watch an image take shape (GIF)](https://timoncool.github.io/art-studio/screenshots/progress.gif)

## Speed & memory (RTX 4090, 1024×1024)

Two consecutive 1024×1024 images for each prompt on an RTX 4090 (24 GB), Windows 11 and CUDA 13. The first includes loading the model. Both times include input preparation, sampling and decoding, not queueing or file export. VRAM is the highest reading for the whole card.

| Model | Weights | Steps | First image | Second image | Peak VRAM |
|---|---|---:|---:|---:|---:|
| Qwen-Image 2.1 Turbo | Q8_0 | 8 | 12.3 s | 4.6 s | 20.8 GiB |
| FLUX.3 Image Klein | Q8_0 | 16 | 9.9 s | 5.0 s | 12.5 GiB |
| Krea 2 Turbo | Q8_0 | 8 | 13.3 s | 5.9 s | 20.2 GiB |
| Ideogram 4.0 | Q4_0 | 20 | 28.0 s | 22.4 s | 20.4 GiB |
| Ideogram 4.6 dev | Q4_K_M | 12 | 13.2 s | 7.6 s | 13.4 GiB |
| P-H3-Image | Q6_K | 8 | 15.3 s | 4.0 s | 20.7 GiB |
| MiniMax H3-Image | Q6_K | 6 | 20.7 s | 3.1 s | 20.7 GiB |
| Fibo 2.0 Edit Turbo | Q4_K_M | 4 | 6.4 s | 3.4 s | 12.4 GiB |
| Krea 2 Raw | Q8_0 | 52 | 79.1 s | 77.3 s | 18.2 GiB |

Earlier comparison with different weights, not the runs above. Backends on the same machine (`FLUX.3 Image Klein Q4_K_M`, `1024×1024`, 16 steps):

| Backend | 1024×1024 (warm / cold) | Peak VRAM | Notes |
|---|---|---:|---|
| CUDA 13 | 6.1 s / 8.3 s | 9.0 GB | Default on RTX 20/30/40/50 (CUDA MMA + implicit GEMM) |
| CUDA 12 | 7.2 s / 10.2 s | 9.7 GB | Maxwell/Pascal/Volta or drivers 525–579 |
| Vulkan | 12.2 s / 22.3 s | 9.2 GB | AMD, Intel and NVIDIA |
| CPU | — / 290.6 s | — | All-variants x64 fallback (SSE4.2 to AVX-512) |

## Model sets

| Set | What it is for | Card memory |
|---|---|---|
| Qwen-Image 2.1 | Turbo for quick drafts, standard for longer runs | 12 / 8 GB |
| FLUX.3 Image Klein | Lightweight generation and reference edits | 8 / 4 GB |
| Z-Image Turbo | Quick photographic images | 8 / 6 GB |
| MOSS Image SFT | Generate or edit with instructions | 8 / 6 GB |
| Iris 3B | Small text-to-image model | 4 GB |
| P-H3-Image | Create from a reference or edit with text | 16 / 12 GB |
| MiniMax H3-Image | Large model with a 32B visual encoder | 24 / 16 GB |
| Ming-Image 0.2 Design | Designs with lettering or transparent backgrounds | 16 / 12 GB |
| Ideogram 4.0 | Text in images | 12 GB |
| Fibo 2.0 | Structured composition or masked changes with Edit Turbo | 12 / 8 GB |
| Krea 2 Turbo | Portraits and photographs | 12 GB |
| Nucleus-Image (Sparse MoE) | Text-to-image with a sparse mixture of experts | 16 / 12 GB |
| Ideogram 4.6 dev | Lettering and layout with the newer development version | 16 / 12 GB |

VRAM is a guide for the default set, not a hard limit. The second figure assumes some weights are offloaded to RAM. Check the selected version, file sizes and licence in **Models → Base models**. Original training weights are listed separately from generator presets.

## Manual Windows component downloads

Every model, encoder and decoder the app can download, with direct links, sizes and where to put each file: [docs/DOWNLOADS.md](docs/DOWNLOADS.md).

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

### Originals and export

By default, the library keeps **one lossless HTJ2K file (.jph)** per new image. Art Studio can decode
a smaller view directly for the grid. You can also choose JPEG XL or WebP lossless for new work.
WebP is useful if you open library files in other apps. The generation recipe travels with the image.

Export PNG for editors, lossless WebP, JPEG flattened on white without the recipe, or the unchanged original. Changing the default
does not convert existing files. Select works in the library to export a ZIP, save to a folder (if the browser supports a folder picker), or convert originals explicitly.
If either side exceeds 16,384 pixels for WebP or is shorter than two pixels for JPEG XL, Art Studio saves new work as HTJ2K instead.

The original retains its recipe. Later ratings and tags from the local assistant live in a separate file.
Export PNG or WebP with parameters to include the review. To share without the recipe or tags, turn off parameters or choose JPEG.

<details>
<summary>Why HTJ2K? Compare two actual images</summary>

HTJ2K reads just the resolution levels needed for a grid tile, without a second full-size file.
On these images it also gave the smallest file. Each lossless format preserved every channel and the recipe.

| Image | Format | Save (ms) | Read (ms) | 256 px tile (ms) | Bytes |
|---|---|---:|---:|---:|---:|
| 1024 × 1024 RGBA | HTJ2K | 153 | 10 | 8 | 1 184 254 |
| | JPEG XL | 292 | 85 | 94 | 1 295 234 |
| | WebP | 184 | 33 | 54 | 1 367 142 |
| 1792 × 1008 RGB | HTJ2K | 247 | 8 | 5 | 1 690 018 |
| | JPEG XL | 429 | 113 | 124 | 1 779 112 |
| | WebP | 475 | 88 | 115 | 1 971 494 |
| 3840 × 2160 RGB* | HTJ2K | 1 112 | 33 | 7 | 7 565 681 |
| | JPEG XL | 2 143 | 773 | 846 | 7 967 223 |
| | WebP | 2 940 | 614 | 675 | 8 780 326 |

Medians of three local Windows CPU runs in the Rust test profile, not release or GPU timings.
Save includes the library entry. Read decodes the master. The tile uses an empty preview cache and includes PNG encoding.
To compare your own image, set `ART_BENCH_IMAGE` to its path and run
`cargo test -p art-server --lib real_master_cost -- --ignored --nocapture`. The test writes to a temporary library.

The 3840 × 2160 codec stress test tiles the 1792 × 1008 RGB source (`ART_BENCH_TILE_4K=1`); it is not native 4K output.
On Windows 11, open originals in Art Studio without installing a system codec. For apps without JPH or JXL support, export PNG or WebP.
These results compare our Rust paths: [j2k](https://github.com/frames-sg/j2k), [zune-jpegxl](https://docs.rs/zune-jpegxl/latest/zune_jpegxl/) + [jxl-oxide](https://github.com/tirr-c/jxl-oxide), and image-webp. They do not benchmark [OpenJPH](https://github.com/aous72/OpenJPH) or libjxl.
The [j2k authors’ CPU comparison](https://github.com/frames-sg/j2k/blob/main/book/performance.md) reports faster full-image OpenJPH decoding on a 16-thread x86 host but not on their Apple systems. We use j2k for its reduced-resolution reads, not a universal speed advantage.
The [Rust JPEG XL encoder](https://docs.rs/zune-jpegxl/latest/zune_jpegxl/) describes itself as a proof of concept without palette support. Our JPEG XL results cover that implementation only.
The encoder receives 8-bit grayscale, RGB or RGBA. Of 176 SD.cpp JPH originals inspected, 151 Qwen Image 2.1 Turbo images had four channels (RGBA), while 23 FLUX.3 Klein and two Ideogram 4.6 images had three (RGB). All 176 headers specified 8-bit samples and standard sRGB without an embedded ICC profile. These observations describe saved originals, not HDR or arbitrary ICC profile preservation.

**Step playback.** One eight-frame recording took 94 ms to decode as APNG (10.23 MB), 336 ms as animated lossless WebP (5.14 MB) and 564 ms as GIF (3.81 MB).
All eight WebP frames matched the decoded APNG pixels; none of the GIF frames did. WebP saved space but took 2.72 s to transcode.
These CPU measurements use Rust decoders, not browser playback or GPU sampling. [Google's WebP comparison](https://developers.google.com/speed/webp/faq) uses different decoders and distinguishes continuous playback from seeking.
For live preview, the same frames occupied 33.82 MB as raw RGBA without codec work, 0.44 MB as lossy JPEG (quality 82), or 7.39 MB as individual lossless WebP files.

</details>

### Reviewing and restoring pictures

Favorite, keep and reject are reversible, mutually exclusive marks. Removing a mark returns the picture to the unreviewed list. Deleting is a separate operation: restore the image and its matching JSON from the system bin to their original location, then reopen the studio. Restore the associated progress file too if you want its animation.

Automatic technical scores measure contrast, not taste. Optional visual review also requires a separate opt-in and an already running local vision assistant. It processes a preview in the background, never downloads or starts a model and never uses external providers. Its score and tags live in the companion JSON, not the original image. Prompt phrases are indexed separately.

[How we chose the format](docs/DECISIONS.md#library-originals).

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
<a href="https://app.lava.top/products/b2b5622d-76aa-4f3f-a551-863974877dc5/46fa7e6f-7a34-4c7c-b171-fab47d03eae0?currency=USD"><img src=".github/donate/en-lava-button-7bb523e7.svg" alt="From any country, including China. One-time donation · Monthly support. Visa · Mastercard · Apple Pay · PayPal · JCB · Diners Club · Discover · PIX · SEPA · iDEAL / Wero · Bancontact · MB WAY · Mir · SBP" width="450"></a>&nbsp;&nbsp;<a href="https://boosty.to/neuro_art"><img src=".github/donate/en-boosty-button-024a53dd.svg" alt="From Russia, Belarus or CIS. Monthly subscription. Visa / Mastercard from any country (USD, EUR) · Russian cards (Mir) · SBP · SberPay" width="370"></a>
</p>
<p>
<a href="DONATE.md"><b>All the ways to support, with instructions</b></a> · <a href="https://timoncool.github.io/art-studio/donate.html">on the site</a>
</p>
<!-- donate:end -->

## License

[MIT](LICENSE). The models are under their own licences, shown in the app before each download.

## Try these workflows

- Portrait: brush over the eyes, choose inpainting and describe the new eye colour. Accept the result as a separate layer.

- Poster: select Ideogram, open zones and place separate boxes for headline and illustration.

- Review: filter Library by score and two colours, open a result and compare it with an earlier work. Choose folders in Auto or Ctrl+P.

### No account

Initial setup shows the statistics box checked. Sending starts only after setup is confirmed. A saved opt-out or an environment prohibition is respected.

**Inpainting example.** Select a region with the mask brush, adjust brush size and the redraw area, then choose a compatible installed model. The MI-GAN eraser is a separate option when its model is available.
