# Decisions

What is decided, when and why. A decision is changed by a new entry, not by editing an old one.

## 2026-11-15

1. **The base is a whole copy of Speech Studio**, renamed and cleared, not a new project filled file by file.
   The studios share one shell (service in the process, setup, queue, MCP, window bridge, hub); starting from the
   working whole keeps all of it and its tests. Source and differences: `SOURCES.md`.
2. **One service crate, subsystems behind facades.** Separate crates only for the engine contract and the
   adapters, because those are what must change independently.
3. **The engine runs in the program's process** behind `art_engine_api::Engine`, as stable-diffusion.cpp does in
   Dungeon Ultimate. The contract does not depend on it: an adapter may talk to a child process or a provider.
4. **A test adapter (`art-engine-mock`) is a full citizen.** It proves the window, the queue and the tools know
   nothing of a real engine, and it lets every screen be built and checked without a model or a card. It is
   registered in debug builds and under `ART_STUDIO_MOCK_ENGINE=1` only.
5. **A task becomes one unit of the queue per picture.** The queue can stop between pictures, reorder, give way
   to an edit and resume after a restart.
6. **A work is an image file with a sidecar; SQLite is an index.** The files stay readable and movable without
   the program; the index is rebuilt from them. Works live in `data/works/<date>/` under readable names, so a
   person finds them in a file manager.
7. **The memory budget of a model is the card's free memory minus 2 GiB** (1.5 GiB for the screen and other
   programs, 0.5 GiB for the engine's peaks). What changes a picture is never applied silently.
8. **The Studio Hub client stays off until the id `art` is registered.** A program must not appear in the live
   hub's data before its registration; `STUDIO_HUB_URL` turns the client on for a test hub.
9. **Look.** Neutral dark surfaces of Dub Studio; one accent, fuchsia (`#d946ef` as text on dark, `#c026d3` as a
   fill under white text). The icon is the word ART in five rainbow bands dissolving into coloured grain; the
   bands and the grain are the brand moments of the window: the progress of a creation and the preview that
   appears from grain.
10. **Ready parts before our own.** Before a piece is written, the way it is done in the programs on the same
    engine is read (`_refs/yasdig`, `dungeon-ultimate/crates/du-image`, the notes on kokon and SceneWorks) and
    what fits our stack is taken. Taken so far: the queue's rules (one picture per unit, the head read again
    after every unit, a change to a picture ahead of a batch) and the two text chunks of a picture from yasdig;
    the capacity formula, the zero-value manifest and the contract test kit from SceneWorks/inference; a stable
    code beside the words of an error from kokon. Not taken: yasdig's own HTTP server and its engine as a child
    process (ours is axum and the engine in the process), kokon's automatic retry at a lower resolution (it
    changes the picture without asking).
11. **A source picture of a recipe is a work of the library, never a path.** A recipe is stored with the work
    and shared inside the image; a path of this computer in it would travel with the file.
12. **The engines are an object the application state owns**, not process-wide statics: tests get an engine set
    of their own, and a real engine is given the folder its library lives in when the set is built.
13. **The updater key and the shell identifier.** Releases are signed with Art Studio's own key
    (`%USERPROFILE%\.tauri\art-studio-updater.key`, read by `scripts/build-release.ps1`); its public half is in
    `desktop/src-tauri/tauri.conf.json`. The identifier is `com.artstudio.desktop`, after Dub and Speech; it does
    not change once a release is out. The program id `art` is registered in Studio Hub.
14. **The window follows the concepts.** A screen in code repeats its concept (composition, hierarchy, sizes,
    motion); a difference is a defect, not a simplification. Work goes one section at a time, each to the end.
15. **There is no Edit section.** Every change to a picture is made where the picture is open; tools, layers and
    the context bar appear on it.
16. **Nothing is said about what is normal.** A line of status appears only for a problem or for work in
    progress; "fits the memory" is not a message.
17. **The viewer zooms with `react-zoom-pan-pinch`** (MIT) inside our own overlay: one transform engine for the
    lightbox and, later, for the picture in place and a before/after comparison that share a zoom. A ready
    lightbox component was not taken because the viewer carries the facts of a work, its actions and the
    comparison, which would have to be built over such a component anyway.
18. **The engine adapter speaks stable-diffusion.cpp's opaque C API** (options set by key, results read by
    accessors; upstream `532d2c1`, 15 Nov 2026). No structure of the library is laid out in Rust, so a field
    added upstream cannot shift a layout silently; a setter that fails is an error with the key. The library's
    commit is checked against `PINS` when it is loaded, and another revision is refused.
19. **The library is built from our fork** (`timoncool/stable-diffusion.cpp`, branch `studio`, upstream merged in)
    by the fork's own script: one library with ggml inside, no AVX-512, machine code for every CUDA architecture.
    Upstream's ready builds were not taken for the first engine because none carries the new API yet; when one
    does, it is compared before another build of ours is made.
20. **A model family is the engine's own recipe.** `art-engine-sdcpp/recipes/*.json` are copies of
    `examples/server/recipes` of the engine: the files a family needs, its defaults, its size step. A family is
    offered only after it ran through the adapter on a real card (`CHECKED`), with the operations seen working;
    defaults are compared with the model authors' cards before a family is turned on.
21. **A model of the catalogue names its files as the neighbour names them.** A file Dungeon Ultimate or another
    studio also downloads has the same address, name, size and checksum, so the shared folder serves one copy.
22. **A refine runs exactly the steps the person asked for.** The engine keeps the last `floor(S * strength) + 1`
    steps of a schedule of `S` (`pipeline/image.cpp`, img2img: its count starts at zero and includes the step that
    leaves the source's noise level; checked on the card, 8 asked at strength 0.5 ran 9 before). The adapter
    schedules `S = ceil(steps / strength)` and hands the engine the strength `(steps - 0.5) / S`, so `floor` lands
    on `steps - 1` whatever the rounding. A refine is limited to strength 0.95 (at 1 the engine drops the source
    and starts from noise); a fill keeps its 1. The longest schedule is a thousand steps (more where more steps
    are asked): a strength too small for that, or 0, is run at the smallest it allows, with the steps still exact. What the person sees as the strength, the scheduled steps and the
    strength given to the engine are kept in the picture's settings. The engine cuts whole steps, so the denoise it
    really applies is `steps / scheduled` (at 4 steps and 0.9 the schedule is 5 and the denoise 0.8): the strength
    shown is the one asked, `engine_strength` and `scheduled_steps` say what ran. A second pass of a refine is
    given its steps explicitly (`hires_steps`, else the steps asked), never the stretched schedule.
23. **A picture changed by words is a reference, not a start.** An edit by words passes its source to the engine
    as the first reference picture (`ref_images`) and sets no `init_image` and no strength, which is how FLUX.3
    Image Klein edits; the pictures a person adds follow it. Klein is offered one added picture (`references: 1`,
    the source and one: what was run on the card); more is raised when more was seen working.
    Krea 2 Turbo is offered none: tried on the card with a reference and no edit LoRA, the engine takes the
    picture in but returns a grid of patches (its edit presets, `docs/guides/edit.md`, are for community edit
    LoRAs); references on Krea come with such a LoRA. Run on the card with `krea2_general_edit_v2_r64` and the
    `krea2_edit` preset an edit by words darkened the sky but replaced the whole scene (the source was not kept), a source plus a fox picture worked, and a Krea request without the LoRA would still be
    accepted and come back as patches, so Krea stays `references: 0` and `edit_by_words` false until a request can
    carry the LoRA with its preset. `edit_by_words` is its own flag of a family, not implied by `references`.
    An edit started from the seed of its source redraws the source (the same noise): the card shows it for Klein
    at seed 11, the source's own; a new seed and an instruction prompt change the scene (`night`: mean luma 108 to
    35). The adapter cannot know the source's seed: whoever builds an edit request
    (the window, a tool) must not default its seed to the source's.
24. **"Stop after the current picture" is a stop of the queue.** The engine's `SD_CANCEL_NEW_LATENTS` skips the
    batch members that have not started; the program makes one picture per run, so what it does for a task is
    cancel the units that wait and let the one in hand finish (`POST /tasks/{task}/cancel`, `when=after_current`;
    `now` ends the one in hand too). The adapter never sends the engine `NEW_LATENTS`: the engine reads it only
    before each latent of a batch and a run is a batch of one, so asked for while the latent is being prepared
    (text encoding, weights read on the first run) it ends the run with no picture and `generation_failed`, and
    asked for later it changes nothing. A soft stop reaching the adapter lets the picture finish; only an abandon
    reaches the engine (`SD_CANCEL_ALL`). The testkit asks at every event of the preparation and while sampling.
25. **The CUDA 12 build is a download of the pinned release** (`sd-engine-cuda12`, the asset of `engine-b0d4b74`,
    186 998 878 bytes, SHA-256 in `setup.rs`), chosen on an NVIDIA card the build and the driver run on
    (`hw::cuda_build`), else Vulkan. Its import `VCOMP140.DLL` belongs to the VC++ runtime the release script
    already brings beside the executable (`build-release.ps1`), so no manifest component is added; because a
    library loaded by a full path does not look in the program's folder, the adapter puts that folder on the
    search path. A test keeps the release script naming `VCOMP140.DLL`.
26. **A time is known or it is unknown.** `plan().seconds` is the median step time of the latest runs of the same
    family, size, build and kind (with references or not) times the steps, plus the median decode, from the run
    journal `runs.jsonl`; with no such run it is `null`. The peak memory of a run is read by the host from the
    driver's count of the process where it gives one (Linux; NVML answers "not available" on a Windows card in
    WDDM mode) and else from the card's memory in use above what other programs held, and the journal says which.
27. **Second pass and step cache are settings of a family, offered after they ran on the card.** `hires_scale`
    (above 1; the target is rounded to the family's size step), `hires_denoise`, `hires_steps`, and `cache_mode`
    (`easycache`, DiT models) with `cache_threshold` are `params` of a family checked with them, so a request
    names them in `raw` and any other key is refused. `hires_steps` is the steps the second pass runs (the engine
    builds its schedule so that exactly that many run: `pipeline/request.cpp`, `make_hires_sigma_schedule`; 0 is
    as many as the first pass; seen on the card as the completed passes `[8, 8]` and `[8, 4]`); a second pass and
    a mask are refused together, since the picture would outgrow its mask. A second pass the engine drops (it only
    warns) is an error, `hires_not_applied`; an upscaler is asked what it is (`sd_upscaler_probe_scale`) before use and its
    result is held to the size it must have. Fast attention and direct convolution are chosen by the engine per
    module: the adapter sends `flash_attn_mode=auto` and `conv_direct_mode=auto` and none of the old flags.
