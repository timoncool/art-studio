# Where the code comes from

Art Studio reuses the code of timoncool's other programs. What is shared as a library is a git dependency
pinned to a revision; what is not a library is a copy, listed here with the commit it was taken at, so a fix
made there can be carried over here and the other way round.

## Git dependencies

| Crate | Repository | Revision |
|---|---|---|
| `dub-core` (feature `ort`), `dub-llm` (the proxy route of outgoing requests) | `timoncool/dub-studio` | `e7fa4cc914e621869400a0975776b0aec0e94112` |
| `studio-hub-client` | `timoncool/studio-hub-client` | `096595d4c4b9ac07dcc5221d79aaa41b4667c36e` |
| `vs-providers` (OpenRouter, Runware and fal) | `timoncool/videosos` | `03eabb3d4dbcaa345d81ce196e9c8b7ec7264c8a` |

`minisign-verify` 0.3 checks the catalogue's signature, the crate Tauri's updater checks updates with; `minisign`
0.9 (tests only) signs the tests' catalogues with a key made in the test.

`cosmic-text` 0.19 (features `std`, `swash`, without `fontconfig`) sets the labels of a grid's picture: shaping,
wrapping and the fallback to the computer's fonts for the scripts the window's font lacks. The window's font,
Onest (SIL OFL 1.1, `crates/art-server/fonts/OFL-Onest.txt`), is built in from `google/fonts`
`ofl/onest/Onest[wght].ttf` at `4c1db3aec83c67dd223dd82a68c039cab30917a9`.

## The catalogue of components: YuE2 Studio

| Here | There | How it differs |
|---|---|---|
| `crates/art-server/src/families/signature.rs` | `crates/music-server/src/components.rs` (`verify`, `PUBLIC_KEYS`) of `timoncool/YuE2-Studio`, branch `next-5-0-1`, `801198b6` | Art Studio's updater key; refusals as the catalogue's codes |
| `crates/art-server/src/families/store.rs` (`refresh`, the kept copy with its `.sig`) | same (`refresh`, `load_downloaded`) | the addresses of Art Studio, the settings' own address, the earlier pins beside the kept copy |
| `scripts/publish-components.ps1` | `scripts/publish-components.ps1` | Art assembles its own engine and model tables before signing; see [components](../distribution/components-src/README.md) |

The current reference for component-only delivery and the support choices in About is Ultimate Music Studio
(`timoncool/YuE2-Studio` at `61f996d3`): `distribution/components-src/build_catalogue.py`,
`crates/music-server/src/recipe_release.rs` and `app/components/SupportAuthor.tsx`. Art uses its own
signature key, image recipes, model slots, platform matrix, and local donation instructions.

## The base: Speech Studio

The repository started as a whole copy of `timoncool/speech-studio` at
`5b9f6a362a9d481d4dd09b88eda260f8f2a6e0b3` (branch `speech-fixes-1022`), renamed (`art-server`, `ART_STUDIO_*`,
port 8798, program id `art`) and cleared of voicing, recognition, Live and the voice library.

| Here | There | How it differs |
|---|---|---|
| `crates/art-server/src/app/` (`bootstrap`, `router`, `state`, `runtime`, `service`, `spa`, `guard`, `http`, `context`, `events`, `revisions`, `files`, `downloads`, `engine_setup`, `setup_api`, `jobs_api`, `ui_api`, `diagnostics`, `journal`, `timings`, `localize`, `secrets_api`, `endpoints`, `studio_settings`) | `crates/speech-server/src/app/` | only the routes of the shell: no speech, listening, voices, chat, cloud speech, OpenAI-compatible API |
| `crates/art-server/src/app/hub.rs` | same | app id `art`; the client does not start until the id is registered (`ID_REGISTERED`) |
| `crates/art-server/src/mcp.rs`, `app/tools.rs`, `app/tools/{catalog, guides, activity, summaries, window, tests}.rs` | same | Art Studio's tools; `app/tools/studio_tools.rs` is rewritten |
| `crates/art-server/src/jobs.rs`, `jobs/store.rs` | same | job kinds `Image`, `Edit`, `Upscale`, `Caption`, `Train`, `Pipeline`, `Download`; no audio limiter |
| `crates/art-server/src/setup.rs`, `setup/*` | same | the mechanism only: the manifest holds the driver notice until the engine and the models are added |
| `crates/art-server/src/engines/hw.rs` | same | unchanged |
| `crates/art-server/src/engines/presets.rs`, `engines/selection.rs` | same | rewritten: presets by the card's memory, the selection keys of Art Studio |
| `crates/art-server/src/platform/`, `i18n.rs`, `locales/` | same | the texts of voicing are being removed |
| `desktop/` | `desktop/` | no global shortcut, autostart or widget window; identifier and updater key of its own |
| `frontend/` | `frontend/` | the shell of the window (top bar, settings, first run, components, resource monitor, hub bars, what's new, agent panel, window bridge); no speech, listening, talk and voices screens; Art Studio's tokens and icon |
| `scripts/` | `scripts/` | release scripts still to be fitted |

## Written here

`crates/art-engine-api`, `crates/art-engine-mock`, `crates/art-engine-testkit`, `scripts/make-icon.mjs`,
`desktop/src-tauri/icons/icon-master.html`, the subsystems `engines` (registry, host, arbiter), `models`,
`create`, `library`, `edit`, `catalog`, `assets` of `crates/art-server`; in `setup.rs` the loose files of the
downloader (`LooseFile`, `fetch_files`, `fetch_planned`) and `setup/testserver.rs`.

## The sites' APIs the catalogue follows

| Site | Reference | Checked |
|---|---|---|
| Civitai | the Civitai Developer site reference, `developer.civitai.com/site/reference/models` (sort, period, `nsfw`, `query` with cursors), `/site/reference/users` (`GET /api/v1/me` for a key), Bearer keys from `/site/guide/getting-started` | live calls of 15.11.2026; the saved answers are `crates/art-server/tests/fixtures/catalog/civitai_*` |
| Hugging Face | the Hub API, `huggingface.co/api/models` (`search`, `filter` with `base_model:<relation>:<repo>`, `sort`, `direction`, `limit`, `full`, `cardData`, paging by the `Link` header), `api/models/{repo}?blobs=true`, `api/whoami-v2` | live calls of 15.11.2026; the saved answers are `crates/art-server/tests/fixtures/catalog/hf_*` |


The following catalogue contracts were captured on 2026-12-04. The SHA-256 column hashes the whole response,
not the fixture excerpt; `crates/art-server/tests/fixtures/catalog/capture_provenance_1204.json` describes the excerpts.

| Request | Whole capture SHA-256 |
|---|---|
| `https://openmodeldb.info/api/v1/models.json` | `425c7b75c61c6d4ea9ee2d6f3374b31cccb275a60a3bf8b005709a37d779a111` |
| `https://civarchive.com/search?q=UltraSharp&rating=safe` | `f5937aa8b4605603116d23d830fcc886af22ec2309e2e6234bc19ddfbd33f0fe` |
| `https://civarchive.com/sha256/0187833b4ab2e095c88ee2e224131c5cc771070f9d9fdea48eaf9134a5cd5b54` | `927b8250497f96b39ccf20b9848c84d202f5a6744a732d73b3dffbf3bee1e63c` |
| `https://civarchive.com/models/3068776?modelVersionId=3494800` | `6acf47d43738bc99d5c0bd5da2c299987837415796f19d0462f655fc2bd422f3` |
| `https://modelscope.cn/openapi/v1/models?search=stable-diffusion&page_number=1&page_size=2` | `3c339878f58e4596b3cc8d59a37362e1a55ad33c6a968803cfd921b499457aa9` |
| `https://modelscope.cn/openapi/v1/models/AI-ModelScope/stable-diffusion-v1-5` | `d5846e54c68642c88d90f3753c3d56a2cd20737c2e499fcd09b862259874b908` |
| `https://modelscope.cn/api/v1/models/AI-ModelScope/stable-diffusion-v1-5/revisions` | `28d09bbdf37ad856c929144b5004a93dd0904f2a112a32be993d007fd158a751` |
| `https://modelscope.cn/api/v1/models/AI-ModelScope/stable-diffusion-v1-5/repo/files?Revision=dc983240dd78d8251f6bbad75fd837e54006b3cc&Recursive=True` | `8a188fe0c6fc7768af108f6e47e5f146011fd184fd64236c0de1cdfcf5c9a39e` |

- CivArchive has no documented catalogue JSON API. The adapter reads only the bounded JSON script
  `__NEXT_DATA__` from the HTML rendered for `/search`, result pages and `/sha256/{hash}`; it never executes
  scripts or renders source HTML. This is an undocumented SSR contract and may break if the site's page or
  script shape changes. The negative `/?q=UltraSharp` capture
  (`f646eefd58a03daccc977635c2bcfa67be33f1a2af6a54938443f255d0eb0ca2`) returned the homepage rather than search data.
  Search uses `rating=safe` or `rating=all` as linked by the search page. The hash route supplies the mirror
  list; only the identical checksum in model-version metadata can supply its size.
- ModelScope follows the [SDK at `2e450ae41c67e940f1d7bf35a9ae3e3113ee0bcb`](https://github.com/modelscope/modelscope/tree/2e450ae41c67e940f1d7bf35a9ae3e3113ee0bcb/modelscope/hub)
  (`_openapi.py` capture `b758bb78db1e430dd3f8371a67b9e1c5301e9a2d8233b30b89cc58b346a7756d`;
  `_legacy_api.py` capture `63b6efb73b2692d01788cae6b2949617f1a0eb3cb184ec28242e98acccd9ad77`).
  A branch is resolved to one commit before making the file request or any `repo?Revision=…&FilePath=…`
  link. The SDK warns that the recursive listing can be truncated with no pagination. The catalogue
  refuses listings of 100 entries or more as potentially incomplete, before projecting model files.
- OpenModelDB's index declares resources with platform, file type, optional size/checksum and
  mirror URLs. A landing-page mirror is retained as a reference, not an installable file. This is
  separate from the embedded, offline `upscale_catalogue_list` compatibility fixture.

## Ideas taken, not code

| What | From |
|---|---|
| A capability manifest whose zero value can do nothing; "refuse, do not ignore"; a contract test kit per engine | SceneWorks/inference (Apache-2.0) |
| One picture per unit of the queue, the head read again after every unit, a change to a picture ahead of a batch | yasdig `src/jobs.rs` (Apache-2.0) |
| Two text chunks in a picture, before its pixels: A1111's `parameters` and the program's own record without paths | yasdig `src/pngmeta.rs` (Apache-2.0) |
| The capacity of the card: `min(total - reserve, free + reclaimable - reserve)` | SceneWorks `memory-strategy-contract.md` |
| An error as a stable code, short words and details | kokon `error.rs` |
| How stable-diffusion.cpp is loaded, called and stopped in a process | `dungeon-ultimate/crates/du-image` (ours) |
| Model families: required files, defaults, size step (`art-engine-sdcpp/recipes/*.json`, copied unchanged) | stable-diffusion.cpp `examples/server/recipes` (MIT) |
| The parts of tensor names that tell a LoRA's family (`lora_markers` of `catalog/families.json`: Krea 2, FLUX.3, Qwen-Image 2.1, MiniMax H3), and the widths of the Qwen3-VL encoders (2560, 4096, 5120) | yasdig `src/discover.rs` `lora_base`, `.claude/rules/families.md` (Apache-2.0: data only) |
| Choosing the largest quantization that fits the card and never swapping a downloaded one | Speech Studio `app/engine_setup.rs` `fit_to_vram` (ours: the rule; the code here is a pure function over the catalogue) |
| The addresses, sizes and checksums of Krea 2 Turbo, its text encoder and decoder | `dungeon-ultimate/crates/du-server/src/setup.rs` (ours) |
| Sites of models behind one interface, a registry of them; an anonymous 401 of the Hub read as "missing or private", a gated repository named by `X-Error-Code: GatedRepo` with "accept the terms on its page" | ComfyUI LoRA Manager `model_sources/*`, `civitai_client.py` (GPL-3.0: ideas only) |
| Civitai's base models from `/api/v1/enums`, not from an error trick; a model's examples with parameters only from the images feed; versions' access by `paidAccess` | CivitAI Browser Neo `PROJECT_LOG.md` (AGPL-3.0: ideas only), Stability Matrix `ICivitApi.cs` (AGPL-3.0: ideas only) |
| LoRAs of a chosen base from the Hub, most downloaded first, adult ones marked | prisme 2.2.0 (MIT: idea only) |
| The fields read from other managers' sidecars: `.civitai.info` (the site's answer for a version), `.metadata.json` (`model_name`, `base_model`, `sha256`, `civitai.*`), `.cm-info.json` (`ModelName`, `BaseModel`, `TrainedWords`, `Hashes`, `Source`); those files are only read | Civitai Helper (no licence stated), ComfyUI LoRA Manager `docs/metadata-json-schema.md` (GPL-3.0), Stability Matrix `ConnectedModelInfo.cs` (AGPL-3.0): the file layouts only, no code |
| Projects as folders with `project.json`: the store's atomic write, the revision counter with its author and the 409 on a save over someone else's, the system recycle bin with a restore from it, the list with search, sort and groups | `speech-studio/crates/speech-server/src/app/revisions.rs`, `speech/api.rs` (`put`, `delete`, `restore`), `app/journal.rs` (`project_name`); the store, the history and the boards are written here |
| Trigger words from three places without duplicates; example pictures kept locally by the file's SHA-256, a picture that fails does not fail the install; deletion to the system's bin | ComfyUI LoRA Manager (GPL-3.0: ideas only) |
## File formats read

| Format | Reference | Checked |
|---|---|---|
| The safetensors header: 8 bytes of length (little-endian), then JSON with `__metadata__` | the safetensors format description (`huggingface/safetensors`, README "Format"); the trainer's keys `ss_base_model_version`, `ss_network_module`, `ss_tag_frequency` are kohya-ss sd-scripts', `modelspec.*` is the Stability AI ModelSpec | files built in the tests; a live Range request of a site's download address is not checked by a test |

## Prompt field texts and data

| What | Source | Checked |
|---|---|---|
| Prompt guides of `create.guide.*` (FLUX.3 Image Klein, Qwen-Image 2.1, Krea 2, Ideogram 4.0, Fibo 2.0, MiniMax H3-Image): the shape of each model's prompt, the RGBA wording of Qwen-Image, quotation marks for words in Krea 2, JSON captions of Ideogram 4.0 and Fibo 2.0, `<Picture N>` references of MiniMax H3-Image, which models take a negative prompt. The texts are our own | the authors' repositories as read into `notes/model-defaults.md` of the studio's design folder (`QwenLM/Qwen-Image-2.1`, `krea-ai/krea-2` `prompting.md`, `black-forest-labs/flux-3-image-klein`, `ideogram-oss/ideogram4`, diffusers `bria_fibo2.md`, the MiniMax H3-Image engine document) | read from the notes only; the authors' files were not opened again |
| Camera card phrases `src/data/frame-options.json` (camera, lens, focal length, aperture, framing, light, film names) | written for the studio; camera and film names are the makers' product names | no test needs a source |
| Tag dictionaries for autocomplete: `src/data/tags/*.json`, each an array of `[name, count]` pairs of booru tag names | `src/data/tags/danbooru.json`: the 50,000 most used names of `tags/danbooru.csv` of `DominikDoom/a1111-sd-webui-tagcomplete` (MIT licence), kept as `[name, count]` pairs (1.2 MB) | fetched 2026-11-17 from the repository's main branch with main's approval; the CSV columns name, category, count, aliases were reduced to name and count |
| Licence lines of `create.guide.licence.*`: Apache-2.0 of the FLUX.3 Image Klein, Krea 2 and Ideogram 4.0 repositories, non-commercial weights of Ideogram 4.0, CC BY-NC weights of Fibo 2.0, the MiniMax community licence (all as recorded in `notes/model-defaults.md`); Qwen Research License Agreement of Qwen-Image 2.1 | the notes above; for Qwen-Image 2.1 the `cardData` of `huggingface.co/api/models/Qwen/Qwen-Image-2.1` (`license_name: qwen-research`) read on 17.11.2026 | read, not downloaded |
| Colour palettes and the colour grade of the camera card (`palette` and `grade` of `src/data/frame-options.json`); the picture's closest palette is found by the studio's own counting of the 5 most common colours | written for the studio | `tests/promptFrame.test.ts` |

## SD.cpp compatibility update — 18 December 2026

- Upstream [9496c7b](https://github.com/leejet/stable-diffusion.cpp/commit/9496c7b72441f32fc82c5628110cc4a408000b3e):
  [Ideogram 4.6 dev recipe](https://github.com/leejet/stable-diffusion.cpp/blob/9496c7b72441f32fc82c5628110cc4a408000b3e/examples/server/recipes/ideogram4-6.json).
  Use the distilled defaults (12 steps, CFG 1, Euler, logit_normal), Qwen3-VL 8B and the Ideogram 4.6 or FLUX.2 VAE.
  Unlike 4.0, this recipe does not use an unconditional transformer.
  [Original model and access terms](https://huggingface.co/ideogram-ai/Ideogram-4.6-dev).
- The upstream change [825c96f](https://github.com/leejet/stable-diffusion.cpp/commit/825c96f) changes
  sd_set_log_callback without renaming its export. Only builds declaring the new sdcpp-c-3 contract use
  the third argument; legacy c-1 and c-2 builds retain the original two-argument call.
- The shipped signed catalogue still points to [engine-ffc9d39](https://github.com/timoncool/stable-diffusion.cpp/releases/tag/engine-ffc9d39).
  No release of that build is relabelled as c-3. The new family is browse-only until compatible builds
  and measured generation evidence exist. Search results are not automatically enabled or installed.

## Image storage and export

Linked dependencies (not copied source): [frames-sg/j2k](https://github.com/frames-sg/j2k) for HTJ2K,
[etemesi254/zune-image](https://github.com/etemesi254/zune-image) for JPEG XL writing,
[tirr-c/jxl-oxide](https://github.com/tirr-c/jxl-oxide) for reading,
[image-rs/image-webp](https://github.com/image-rs/image-webp) for VP8L,
[image-rs/image-png](https://github.com/image-rs/image-png) for PNG,
[jpeg-encoder](https://crates.io/crates/jpeg-encoder) for JPEG and
[fflate](https://github.com/101arrowz/fflate) for uncompressed ZIP assembly.
[AlchemyViewer/pnj2k](https://github.com/AlchemyViewer/pnj2k) is an independent test decoder only.
