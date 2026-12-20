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
22. **The stall limit of a running picture is 600 seconds** (the setting `stall_seconds`, 30 to 86400, read when a
    job starts). An engine reports once when it starts loading and then says nothing until its first step: a large
    model read from a hard disk, or a first step with weights offloaded, can be silent for minutes, and a limit
    that stops a slow but working run is worse than a run that is stopped late. After the stop is asked the body
    has 15 seconds to return; if it does not, the queue goes on without it and the job is an error
    `engine_stalled`.
23. **A unit's record is its own `job.json`; the task's `batch.json` keeps a copy of the states.** Units live under
    `data/tasks/<task>/<index>/` (Speech has no batch layout to follow: its `batch.json` hit is a speech
    request). The copy is updated as the queue tells the task how a unit ended, under the queue's lock, so no
    reader sees a unit ended before its task knows it; on a start the unit's own record wins.
24. **Order is counted among the jobs that wait**, from 0: `top` runs next, `up` and `down` move one place,
    `position` n puts a job after n others. A job moved to the top is marked as put ahead, so a later change to a
    picture does not slip in front of what the person put first. The `position` of a job's snapshot also counts
    the job that runs; the `position` an order writes does not (a tool says so).
25. **The queue's own records are removed for good, not sent to the trash.** `data/tasks/<task>/` holds only the
    program's bookkeeping (the recipe copy, the units' records); the pictures are works of the library and are
    never touched by it. "Clear recent" and the cap of 200 finished tasks remove those folders with
    `remove_dir_all`: hundreds of small folders in the recycle bin would be noise the person never asked for.
    A task that can still be continued (interrupted) is never removed. Main's ruling: the job records under
    `data/tasks` are internal bookkeeping, not the person's files, so removing them directly is right and AGENTS.md's
    trash rule does not apply to them.
26. **A task is put first with `first: true`** (on `POST /tasks` and `image_create`), after the window's words
    "first in the queue"; the queue's own word for what it does is "ahead".
27. **The queue is saved to a file by recipes, not by records.** `POST /queue/save` writes the recipe (seeds
included) and the `first` flag of every task that still has a waiting picture, in the order the queue runs them,
to a new file (an existing file is never overwritten); `POST /queue/load` queues each as a new task, so a saved
task is made whole again, a picture that was already made included. A task the studio cannot make now is named in
`refused`; the others are queued. This is the file part of rows H13 and R13; scheduling is not part of it.
28. **A restart that cannot read what it needs never lets a picture be made twice.** If the library cannot be listed
    when the service starts, the task's interrupted units stay `interrupted` and the task is marked unreconciled in
    memory; `continue` first checks them against the library again and is refused with the library's error if it
    still cannot be read. A `batch.json` that cannot be parsed is kept as a `broken` entry (code
    `task_record_broken`, the reason) in the task list; every order on it is refused except `task_discard`, which
    removes its folder. A task whose recording failed leaves nothing on disk.
29. **The grammar of a prompt (`crates/art-server/src/prompts`).** It follows Dynamic Prompts (MIT) and the A1111
    wildcards extension, with one change: a fault is a refusal, never text. Recognised, in this order of reading:
    - `{a|b|c}` chooses one option, options may be empty (`{a|}`) and nest; `{3::a|b}` weighs an option (a number
      above zero, a plain number before `::`); `{2$$a|b|c}` takes two distinct options in their order, `{1-2$$a|b|c}`
      one or two, `{2$$ and $$a|b|c}` joins them with " and " (", " otherwise). More than the list holds is refused.
    - `__name__` and `__folder/name__` take one value of a wildcard, by its weight; a value is a line of the file,
      may be `2::text` and may use the whole syntax, to a depth of 12 (a loop is refused). A name is read only when
      it closes with `__` on letters, digits, `-`, `_` and `/`; double underscores that close nothing (`__init x`, `__ b`) are text. `__init__` is a call of the wildcard `init`
      and is refused when there is none; write it literally as `\_\_init\_\_`.
    - `${name=value}` expands `value` once and keeps the text, prints nothing; `${name}` writes it, so a choice made
      once is the same everywhere; `${name:default}` writes the default when nothing was set. A variable used before
      it is defined is refused.
    - Parameterized templates, as in Dynamic Prompts' syntax guide: `__name(season=winter, mood="calm")__` sets
      variables (literal texts without commas) for the length of that call and puts them back after it; a variable
      set before the call is seen inside the wildcard's values, so `In ${season}, I wear ${season} shirts` is a
      template. A parameter that the value uses and nobody set is refused unless it has a default.
    - A variable defined inside one option of a choice, or inside one value of a wildcard, is known only there; use
      outside it is refused whatever the seed, so a refusal never depends on the draw.
    - `#` or `//` after a space or at the start of a line is a comment to the line's end (`http://`, `C#` are text).
      A comment is taken out before the template is stored; a bracket inside a comment does not count.
    - `\` before one of `{ } | $ # / _ \` writes the character; `{prompt}` is special only in a style's text.
    - Expansion is deterministic: a splitmix64 generator seeded with the picture's seed, one stream per text (the
      prompt, then the negative part), no hashing of maps. The seed alone decides, not the place in the batch.
    - Every branch is checked before any seed is drawn (unknown wildcard, unknown variable, loops), so a refusal
      never depends on the seed and nothing is queued when a task is refused.
    - "All ways" lists the ways in a fixed order (the last choice moves fastest, a variable is one way) and counts up
      to 10000; a pick of several is a combination, not a permutation.
    The text a work keeps is `prompt` (what ran); `template` is what was typed without comments and is stored only
    when it differs from `prompt` or when styles were put around it. A recipe that has a `template` is final: its
    `prompt` and `negative` are not expanded or styled again, so a kept recipe repeats the picture. Styles wrap the
    typed text as trees, not as joined strings: what was typed is parsed once, a style's `{prompt}` takes it whole.
    YAML is read by a strict reader of the subset an import needs (lists, names holding lists, `[a, b]`, quoted
    texts, comments), because no YAML library is among the dependencies; anything else is refused with its line.
    A task continued after a restart writes its pictures' texts again from the kept recipe and the same seeds, so
    each picture gets the text it would have had; the purpose of a program's own picture (a style's cover) is kept
    in the task's record.

## 2026-11-17

30. **The catalogue of families is a document, not code** (`catalog/families.json`, schema 1): the build embeds
    it and a newer revision is fetched without a release. The download manifest keeps one record per file of
    it, so "every downloaded file is a manifest record with a pinned address, size and SHA-256" still holds. A
    document that comes into use is leaked for the life of the process, because the manifest's records are
    `&'static`; that happens at start and when a refresh brings a higher revision.
31. **Which files the document lists** (sizes and checksums from the Hugging Face API, 15 Nov 2026; nothing was
    downloaded or run). Qwen-Image 2.1 and Turbo: `unsloth` (one ladder for both; the engine author's repository
    has no Turbo). FLUX.3 Klein and Klein Base: `unsloth`, Krea 2 Turbo and the 4B encoder Q4_K_M as Dungeon
    Ultimate names them. Ideogram 4.0: the pairs the spec names, `leejet` Q4_0 and `stduhpf` Q8_0 (the full
    paired ladder of `molbal` is not taken: the spec does not name it). Fibo 2.0: `molbal`. MiniMax H3-Image:
    `Abiray` Q4_K_M and Q5_K_M, `Hearthscale` Q8_0. The 8B encoder: `Qwen/Qwen3-VL-8B-Instruct-GGUF` (the spec's
    table; Q4_K_M and Q8_0 only). The MiniMax encoder: `leejet/MiniMax-H3-GGUF` Q4_K_M (18.2 GB), the file the
    engine's guide names and whose size is the spec's "about 18 GB"; the spec's table names
    `nif0/Qwen3-VL-32B-Instruct-MiniMax-H3-GGUF`, whose Q4_K_M is 14.9 GB with the layers after 49 cut and whose
    README points at a ComfyUI fork, not at the engine: it is the candidate if the engine reads it. Krea 2 Raw
    has no files yet: no checked record of its quantizations exists. The licence name is written only where a
    source states it; elsewhere the document gives the model's page.
32. **The memory a quantization takes is an estimate**: the files' lengths plus the family's `work_bytes`
    (1.5 GB, 3 GB for MiniMax H3-Image: not measured), against the card's memory minus 2 GiB (decision 7). With
    it the main set fits 12 GB with the encoder leaving the card before the model draws and 8 GB the same way
    with the smallest quantizations, as the spec's table says. The figures are replaced by measured ones when
    the families are run on a card. **Where the estimate and the spec's set table disagree, the table wins**
    (the spec is the higher document): the estimate puts FLUX.3 Klein's smallest files at about 7.1 GiB, the
    table makes the light set the one "for 4–6 GB with swapping". So keeping part of a model in the computer's
    memory is a fit state of its own: on a card of at least the set's `for_gb.with_swap_from` gigabytes (the
    least of the sets a family is in; the card's memory rounded to the gigabytes it is sold by, since a
    "24 GB" card answers 24564 MiB) a quantization the estimate calls too large is `fits_with_offload`, with
    `offload.card_bytes` (the card filled to its reserve) and `offload.ram_bytes` (the rest). Every
    quantization gets the state on such a card, each with its own bytes; the one picked is the smallest
    (`smallest_with_offload`), because the less lies in the computer's memory the faster it draws. Below that
    card it is `does_not_fit`. A family of no set has no such card and keeps the estimate alone.
33. **What a person added by hand does not run yet, and the answers say so.** A LoRA works when its family is
    offered by an engine and that family takes LoRAs there; a checkpoint or a VAE put into the folders is
    "installs, but will not run" until user files are wired into the slots of a model.
34. **Only a set that works is recommended.** The set offered for a card is the one that asks for the most
    memory among those the card has enough for and whose models all work in this build (the engines' manifests
    say so). When no such set works, nothing is recommended. A set that installs and will not run can still be
    installed: the set says why (`compat`, `wont_run`) and the install answers the same (`wont_run`).
35. **"At least N GB" is the smallest card a model is not "does not fit" on**, whatever is on disk and whatever
    the card is: the smaller of the card its smallest files fit by the estimate (the 2 GiB reserve of decision
    7 included) and the card its set is stated for with a part in the computer's memory (decision 32). The
    figure and the marks come from one test, so a card below the figure never fits and a card at it does; for
    a figure that comes from a set it is the least memory a card sold as N GB answers (N GiB less half a GiB),
    and `for_gb` of the set, the marks and the figure say the same.
36. **The family a site states stays; tensors speak for a file no site speaks for.** The order for an
    installed file: the program's own record of the site (`art.json`), another program's site record beside
    the file (`civitai.info` and the like), then, for a LoRA without either, the names of its tensors, then
    the folder, then the base a record or a header names. Row J53 puts the tensors above the record inside
    the file, not above the site: sibling families (FLUX.3 Klein and Klein Base, Qwen-Image 2.1 and Turbo,
    Krea 2 and Krea 2 Turbo) name their tensors alike and only one of each pair lists markers, so tensors
    first would move a LoRA the site calls Klein Base to Klein.
37. **"Krea 2" is the base model (`krea2-raw`) everywhere.** Civitai has two values, "Krea 2" and
    "Krea 2 Turbo" (its enums, recorded in `tests/fixtures/catalog/civitai_enums.json`); the recorded pages of
    its "Krea 2" LoRAs link `krea/Krea-2-Raw` as the base they were trained on. So the site's "Krea 2", the
    same word in a sidecar and `krea2` / `krea 2` / `krea-2` in a header are all `krea2-raw`, and the fast
    model is named in full (`krea2-turbo`, "Krea 2 Turbo"). A document where one name, however written,
    belongs to two families is refused (`base_name_twice`). Not decided here: a LoRA of the base is made to
    run on the fast model too (the catalogue's own identity-edit LoRA is one), while a LoRA whose family is
    `krea2-raw` is "installs, but will not run" and is refused on a `krea2-turbo` request as of another
    family; letting sibling families share LoRAs is a rule of the request form, not of the names.
38. **A file of a pinned length is told by its SHA-256 once it was read whole.** Reading every model on every
    look would take minutes, so a look reads nothing: it uses the hash kept beside the file
    (`<file>.json`, the install record of `setup`, with the file's length and time of change; a file changed
    since is unknown again). The hash is kept by every download of a catalogue file (fetched, found in place
    or taken from a neighbour: each is read whole there) and by the two routes that may write over a file:
    `/setup/download` reads a file of a pinned length that has no kept hash before it decides, and
    `/families/install` with `update` reads the files it would replace before one goes to the recycle bin
    (the rest of its plan is the look `GET /families` showed). On a step that may write over the file both
    answer it the same way: named in `unrecognised`, and 409 `unrecognised_file` when nothing else is left
    to fetch. An install without `update` writes over nothing and reads nothing: an unread file of an earlier
    pin's length is listed in `outdated` there until something reads it. With the
    hash known, the same length with another hash is `unrecognised` (never written over), with an earlier
    pin's hash `outdated` (replaced only with consent); a file never read whole is still told by its length.
39. **The launches of a finished picture.** "Slightly different" is a refinement of the picture at strength 0.3,
    "Strongly different" at 0.6 (the service's own default), both by the model chosen in the form, so what stops
    them is known before the press; "More like this", "4 variants with other seeds" and "Repeat exactly" send the
    picture's own recipe (new seeds, or the picture's own seed once). The strength of "Refine" stops at 95 %:
    100 % ignores the start picture and is a creation. "Repeat the settings" gives the form the prompt, the steps,
    the seed and the sections, never a size, and the model only when it is installed (K42); what it left is said in
    a line under the main button. These launches live in the picture's "More" menu, in the viewer and in the
    palette: the approved row of actions under the picture stays as the concept draws it. Words typed in the
    Variations mode stand in for the picture's prompt in all three kinds; "More like this" is judged by the
    picture's own model, the other two by the form's.
    **The main button has a menu beside it** (A29 "a menu beside the button to choose the mode by hand", A45
    "button menu"): Create, Variations, Refine, Upscale, Extend with the current one marked, then "4 variants with
    other seeds". The concept `create-proto.html` draws the button without a caret; the row of FEATURES is the
    senior document, so the caret is added and the departure is recorded here. A mode opens even when the model
    cannot do it: the button then names the reason, no entry is silenced by a tooltip.
40. **A blocked main button is not disabled.** It reads "Create · N problems" and a click opens the reasons with
    their fixes inside the composer; an empty prompt is one of the reasons. The route ("model · size · 1 prompt ×
    N → N pictures → to the gallery · time") is a visible line under the button. The end of a task is told by a
    sound, which the switch "Sounds" of the settings turns off, and by a system notification when the window is
    not in front, which depends only on the permission the person gave the window.
    **What is left is a rounded estimate, not a clock** (SCREENS 15): up to the next 5 s below a minute ("~40 s
    left"), whole minutes below an hour, hours with minutes above. In the window header the estimate stands in the
    place of the spinner; the spinner stays only while nothing measures the time yet (no plan time and no step
    made). How long a phase already lasts is measured, so it stays a clock ("Loading the model · for 0:12").
    **V and U** (SCREENS 3 and 18) open the Variations and the Upscale of the finished picture on the Create
    screen and in its viewer, by the key's place on the keyboard; they open the mode and never launch.
41. **A reference is named in the prompt by `@N`, and the window words it for the model.** `@N` is the number on the
    reference's card. Before sending, the window turns each `@N` into the family's own name for the picture, where K
    is the picture's place among those sent (switched-off references do not count). Sources: Qwen-Image 2.1 and its
    Turbo take `<image1>`, `<image2>` (kokon, `notes/model-defaults.md` 1.3; Turbo is the same line); Fibo 2.0 takes
    `<image_1>`, `<image_2>` (`notes/model-defaults.md` 1.8, the engine's `docs/models/fibo2.md`); MiniMax H3 Image
    takes `<Picture 1>`, `<Picture 2>` in order (the author's README, `notes/model-defaults.md` 1.10,
    `notes/engine.md`; P-H3 reads the same way, its family id is added when a recipe for it exists). FLUX.3 Klein, Krea 2 and Ideogram 4 have no documented syntax, so they get plain words,
    `image K`. The table is `FAMILY_TAGS` in `sections/references/logic.ts`; a family is added there when its
    notes give a syntax. `<ref_image_N>` of InvokeAI is that program's tag and is not used.
    The meaning of a reference ("composition", "object") has no field in the recipe (`PictureRef` is a work or an
    input and refuses anything else), so it only changes the words of its `@N` ("the composition of image 2").
42. **References are handed to the model at about 1 MP, by the window.** The service reads a reference at full
    size, so the window sends a work as it is only when it is uncropped, has no margins and holds at most 1 MiPx;
    anything else is drawn again on a canvas (crop, margins of mid grey, scale down) and kept as an input. The
    switch "Detail of references: normal / full" turns the reduction off.
    `@N` stays on its picture: moving a card or removing one renumbers the tokens already typed (a removed picture's
    token becomes `@0`, a problem that blocks, and the undo gives the prompt back); a recall turns the family's
    words back into `@N` and the meanings with them. A work dropped on the prompt field brings back its prompt and
    settings (B34); a work or a file dropped on the references panel or a card becomes a reference; adding is
    limited to what the model takes (a button off with the reason, a notice for a drop).
43. **A model switch keeps the person's intent and gives each model its own numbers.** Row A21 ("the prompt and the
    settings survive, all undoable") and rows A3 / A4 (defaults by model; only the difference is kept) are both met:
    the prompt, the Avoid text, the seed, the count, an allowed size and the form sections go to the new model;
    LoRAs and references the new model cannot take are switched off and come back when the model comes back. Steps,
    guidance, sampler, scheduler and engine settings take the new model's defaults, and what the person tuned for
    the previous model is kept for that model and returns when it is chosen again. The notice of the switch lists
    every value that changed or was switched off, and its Undo brings all of them back at once.
44. **A refine runs exactly the steps the person asked for.** The engine keeps the last `floor(S * strength) + 1`
    steps of a schedule of `S` (`pipeline/image.cpp`, img2img: its count starts at zero and includes the step that
    leaves the source's noise level; checked on the card, 8 asked at strength 0.5 ran 9 before). The adapter
    schedules `S = ceil(steps / strength)` and hands the engine the strength `(steps - 0.5) / S`, so `floor` lands
    on `steps - 1` whatever the rounding (8 steps at 0.5: `S` 16, engine strength 7.5 / 16 = 0.46875). A refine
    above strength 0.95 is refused, never run weaker than asked (at 1 the engine drops the source and starts from
    noise): the family publishes the limit (`caps.max_refine_strength`), `validate` refuses a refine above it with
    `bad_request` on `source.strength` and its own text naming the limit, and the window's strength control stops
    at it (and sends the same value it shows); a fill keeps its 1. The longest schedule is a thousand steps (more where more steps
    are asked): a strength too small for that, or 0, is run at the smallest it allows, with the steps still exact. What the person sees as the strength, the scheduled steps and the
    strength given to the engine are kept in the picture's settings. The engine cuts whole steps, so the denoise it
    really applies is `steps / scheduled` (at 4 steps and 0.9 the schedule is 5 and the denoise 0.8): the strength
    shown is the one asked, `engine_strength` and `scheduled_steps` say what ran. A second pass of a refine is
    given its steps explicitly (`hires_steps`, else the steps asked), never the stretched schedule.
45. **A picture changed by words is a reference, not a start.** An edit by words passes its source to the engine
    as the first reference picture (`ref_images`) and sets no `init_image` and no strength, which is how FLUX.3
    Image Klein edits; the pictures a person adds follow it. Klein is offered four reference pictures
    (`references: 4`): run on the card, a create with two, three and four pictures of distinct subjects (a fox, a
    bicycle, an umbrella, a teapot) showed every subject, and an edit of a cabin with all four put all four in
    front of the kept cabin. The spec names up to ten; five to ten were not run and are not offered. The plan
    counts what the pictures take (`REFERENCE_BASE_BYTES` and `REFERENCE_BYTES_PER_PIXEL` of the adapter, from
    peaks measured at 0, 1, 2, 4 and 5 pictures of 1 MP). Klein takes a LoRA: a style LoRA of the Klein Base tree
    (`diffusers-modular/flux3-tarot-lora`, diffusers format) ran on the card at weights 1 and 0.6, the engine
    naming it at the weight asked, the picture turned into a Rider-Waite card, less at 0.6.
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
46. **"Stop after the current picture" is a stop of the queue, and nothing of it reaches the engine.** The engine's
    `SD_CANCEL_NEW_LATENTS` skips the batch members that have not started; the program makes one picture per run, so
    the queue's own stop (`POST /tasks/{id}/stop`, `when: after_current`, tool `task_stop`) cancels the units that
    wait and leaves the one in hand alone; `when: now` cancels it, which reaches the engine as an abandon
    (`SD_CANCEL_ALL`). The adapter never sends the engine `NEW_LATENTS`: the engine reads it only before each
    latent of a batch and a run is a batch of one, so asked for while the latent is being prepared (text encoding,
    weights read on the first run) it ends the run with no picture and `generation_failed`, and asked for later it
    changes nothing. `CancelKind::AfterCurrent` stays a promise of the engine contract (an engine handed it lets the
    picture finish; the testkit asks at every event of the preparation and while sampling), but no part of the
    service sends it: a separate "finish current" signal of a job would add nothing to the queue's stop, so the host
    ends a run on any stop asked before its steps begin, as the queue's `now` means.
47. **The CUDA 12 build is a download of the pinned release** (`sd-engine-cuda12`, the asset of `engine-b0d4b74`,
    186 998 878 bytes, SHA-256 in `setup.rs`), chosen on an NVIDIA card the build and the driver run on
    (`hw::cuda_build`), else Vulkan. Its import `VCOMP140.DLL` belongs to the VC++ runtime the release script
    already brings beside the executable (`build-release.ps1`), so no manifest component is added; because a
    library loaded by a full path does not look in the program's folder, the adapter puts that folder on the
    search path. A test keeps the release script naming `VCOMP140.DLL`.
    For `afa86a6`, Windows `ggml-cuda.dll` imports `cudart64_12.dll` even with CMake's CUDA runtime set to Static.
    Install CUDA 12.9.79 and cuBLAS 12.9.2.10 together from their pinned NVIDIA wheels. Test the module without
    a CUDA Toolkit on PATH and require a computation on CUDA0, not just a successful CPU fallback.
48. **A time is known or it is unknown.** `plan().seconds` is the median step time of the latest runs of the same
    family, size, build and number of reference pictures (an edit's source counted; on the card four steps at
    1024 took 3.0 s with one picture, 10 s with four, 12.3 s with five) times the steps, plus the median decode,
    from the run journal `runs.jsonl`; with no such run it is `null`, and so is it for a request with a LoRA or a
    setting of the model's own away from its default (a LoRA made Klein's steps 4.5 a second instead of 3.0). The peak memory of a run is read by the host from the
    driver's count of the process where it gives one (Linux; NVML answers "not available" on a Windows card in
    WDDM mode) and else from the card's memory in use above what other programs held, and the journal says which.
49. **Second pass and step cache are settings of a family, offered after they ran on the card.** `hires_scale`
    (above 1; the target is rounded to the family's size step), `hires_denoise`, `hires_steps`, and `cache_mode`
    (`easycache`, DiT models) with `cache_threshold` are `params` of a family checked with them, so a request
    names them in `raw` and any other key is refused. `hires_steps` is the steps the second pass runs (the engine
    builds its schedule so that exactly that many run: `pipeline/request.cpp`, `make_hires_sigma_schedule`; 0 is
    as many as the first pass; seen on the card as the completed passes `[8, 8]` and `[8, 4]`); a second pass and
    a mask are refused together, since the picture would outgrow its mask. A second pass the engine drops (it only
    warns) is an error, `hires_not_applied`; an upscaler is asked what it is (`sd_upscaler_probe_scale`) before use and its
    result is held to the size it must have. Fast attention and direct convolution are chosen by the engine per
    module: the adapter sends `flash_attn_mode=auto` and `conv_direct_mode=auto` and none of the old flags.
    Attention is also a family setting `attn_type` (`auto`, `flash`, `sage`, `int8`, `disabled`; CUDA only, never
    Upscale). `auto` stays the default for every family: the card A/B showed small and inconsistent differences
    between Flash and INT8 (on 19.12 `e018b8b`, 1024x1024, seed 42100: Ideogram 4.6 8.49 s INT8 against 10.66 s
    Flash, Krea 2 Turbo 11.34 s INT8 against 11.36 s Auto), and the engine may pick kernels per layer; a person may
    still choose another mode explicitly, the report of the run says when `int8` was applied.
50. **A family's own settings are held to what the family publishes, by `validate`.** Every `raw` value is checked
    against its `ParamSpec` before anything runs, by the service and by every engine alike: a key the family does
    not list, a value of another kind, a choice not in `choices`, and a number outside `min` to `max` are refused
    (`bad_request`; out of range is `OutOfRange` with the bounds, which the answer carries as `details.min` and
    `details.max`), never brought into range. The adapter's readers of the second pass and the step cache keep no
    ranges of their own, so `hires_steps` stops at the 60 its `ParamSpec` says (it took a thousand before).
    The test engine counts the bytes of the pictures each run holds and plans the same, so the testkit's check that
    a plan covers a measured peak (`peak_source` `engine`) asserts a real number for it.
51. **The first run waits for the least model of the card, and `ready` keeps meaning "pictures can be made here".**
    The least model is the smallest family (by the card it needs, `least_card_bytes`; ties keep the order the set
    names them) of the set offered for the card (`recommend_from_gb`), with the engine build for the platform; on
    8 GB and below that is FLUX.3 Image Klein, on 24 GB Qwen-Image 2.1 Turbo, with no card the light set. The
    quantization is the one the card holds, or the smallest with the low-memory choice. These components are
    required while the mode is local, the card can run the least model (below the set's `with_swap_from` it
    cannot) and no model that works here is on disk whole. The rule is `families::minimum`, pure over the
    document, the card's memory, the engines and the disk, so tests need no hardware.
52. **How the first run is left is its own fact** (`first-run.json`: passed, how, low memory), apart from `ready`:
    the cloud, "mixed" and "just look around" leave it without models, and the window opens on `ready` or
    `passed`. A computer that cannot run the least model is not held back: its exits are the cloud, looking
    around, and checking again, and no download is required.
53. **Statistics are off until the box is ticked.** The hub client counts and sends only after a recorded
    choice and while it is on; the window used to record the default (on) for an install that never saw the box.
    The first-run box starts unticked, leaving the first run records the box as it stands, and nothing records a
    choice on the person's behalf. Consents ("do not ask again") are kept in `consents.json` and taken back in
    Settings, Privacy; today the only one is the download question. The "memory" consent is not shipped: no
    question that could use it exists until the swap/offload confirmation of the stage-2 launch task.
54. **A model on disk whole is the model of the first run.** When a model that works here is complete on disk
    (the least model's family first, else the first in the catalogue), no file is owed: the gate, `missing_bytes`
    and the download name only the engine build of that model's engine, the first picture is made with it
    (`picture_family`), and the run is recorded as `own_models` when it was there at the start or imported.
55. **The memory of the card that chooses the set is `hw::card_memory`:** NVML first, else the display adapter's
    own memory (AMD, Intel Arc: the Vulkan build). An adapter that reports under 1 GiB is an integrated one with no
    memory of its own and counts as no card, so it takes the processor path and is not told it cannot run.
    CUDA memory budgets (the arbiter, `fit_to_vram`) stay on NVML; the CUDA build is chosen by `hw::cuda_build`
    (decision 47).
56. **A computer that cannot run the least model always sees the first run** (`firstRun.waitsForExit` of
    `/setup/status`, from `first_run::waits_for_an_exit`): the gate names nothing there, so `ready` is vacuously true,
    and the window shows the Machine screen with its exits until one is taken (`passed`). `ready` keeps its meaning.
57. **Nothing reaches the studios' hub before the statistics box is ticked, and nothing in the mode without the
    network** (main, fix round 4: the brief and regression 20 hold; an answer "no" or a box left empty does not
    open the hub). The client is wired as CONTRACT step 1 says: `Hub::spawn` runs once the box is ticked and
    `offline` is off (`app::hub::start_when_open`), so its feed and its report turns, the re-send after work
    included, are the client's own. The hub's HTTP client refuses every connection while the hub is closed (a
    connector layer reading the tick and `offline` on each request, no connection kept for reuse), so a tick taken
    back or the mode switched on after the start stops it too. The hub's own routes that reach the network
    (`/v1/hub/refresh`, `/flush`, `/media/*`) answer 409 `offline` or `statistics_off`, and the exit flush is
    skipped offline. The privacy table's news row is on only while the box is ticked and `offline` is off.
58. **The first run's refusals and its record.** A refused precondition answers 409 (`not_installed`, `no_set`,
    `cannot_run_here`: a download of a set or a least model this computer cannot run), an unreadable
    `first-run.json` 422 `first_run_unreadable`. The setup status never fails on that file: `firstRun.error`
    names it, `ready` is false and the window shows the error with "Try again", so `/setup/remove`, `/browse`
    and `/import` still answer after their action. The record and the consents are changed read-modify-write
    under one lock of the process and written to a temporary file of a unique name renamed into place.
59. **One table of keys; the window reads it, the editor changes it.** `lib/keymap.ts` holds the defaults of
    `SCREENS.md` section 18 by area, the choice of an action for a key (the focused area's own wins over "Everywhere";
    a plain key is silent while a field has the focus) and the checks of a new key: red (refused) when another action
    is heard in an area where this one is also heard, "Everywhere" counting for all and the library for the feed's
    keys except creating; yellow (allowed, marked) for the same key in an apart area. What the person changed is kept
    in `localStorage` under `art-studio:keys`, overrides only; an unreadable value is named in the editor and the
    defaults are used. The service has no settings route for this, so none was added.
    The area is read from the focus: the open viewer, then `data-key-area`, then known parts of the screens, then the
    screen. The Ctrl+K palette opens over any window, a field and a dialog included (W9); it replaces the earlier rule
    that kept it shut over a dialog. F10 (fullscreen) and `?` (the list) are kept as actions outside the table; F11 is
    "work only" and stays unbound until the frame task binds it.
60. **Keys, fix round 1.** Every handler of a screen that exists today reads the table (`pressed` on an element,
    `heard` on the window, which also checks the area and the plain-key rule): the feed, the viewer, the models
    screen, Create's launch keys, the scale. Moves are one action per direction (`feed-prev`, `feed-next`,
    `models-up/down/left/right`). Shift extends a walk or a range of ticks and is not part of the key.
    The viewer follows section 18: F fits, 1 is 100 %, T the film strip; 0 no longer fits and F no longer toggles
    fullscreen (F10 and the toolbar button do). The details panel stays on I as the extra action `viewer-panel`.
    The viewer's V and U are `viewer-vary` and `viewer-upscale`; `=` and `_` count as `+` and `-` there.
    The interface scale is three actions of "Everywhere": `scale-up` (Ctrl++, Ctrl+=), `scale-down` (Ctrl+-, Ctrl+_),
    `scale-reset` (Ctrl+0). Ctrl+0 is also `canvas-fit`: the area's own action wins in the canvas, so the pair is
    allowed (yellow); any other action of "Everywhere" on these keys is refused. Not read by a key: Esc of the viewer
    (a layer closes by Esc), the mention list of the prompt (its arrows, Enter, Tab and Esc belong to the open list,
    `@` is typed text and no key can replace it), so `prompt-attach` and `viewer-back` stay marked "not read yet".
61. **Keys, fix round 2.** A plain key (no Ctrl or Alt) cannot be set for an action of the prompt field: the editor
    refuses it with the reason, and the handlers (`heard`) stay silent in a field if one is stored. `prompt-attach` is
    the exception, its key is typed text. Keys the window already acted on outside the table are extra actions of
    their area, beyond section 18: `feed-first` (Home), `feed-last` (End), `feed-select-all` (Ctrl+A),
    `feed-clear-selection` (Escape), `models-select-all` (Ctrl+A), `models-several` (B). They are remappable, listed
    and checked for conflicts like the rest. A palette command whose id is not its action's id names the action in
    the optional `action` field of `Command`; the palette shows and searches that action's keys. Keys that stay
    outside the table belong to an open widget, not to an area: the lists of menus, the model picker, the mention
    list, the size and name fields (Enter), the extend frame's arrows, and Esc that closes a popup.
62. **Keys, fix round 4; one boundary for every part loaded on demand.** An action of "Everywhere" takes only Ctrl or
    Alt chords and F keys (section 18); the editor refuses a plain key for it, except a plain key of its own defaults
    (`?` of the keys list). Resetting one action checks each default key like a recorded one and is refused, with the
    holder named, when another action of a shared area holds it now; a red conflict already stored is shown red on
    both rows. A handler that reads several actions with Shift extending some of them picks with `pickKey`: an exact
    key of any of its actions first, then the press without Shift among the extending ones, one action per press.
    Every `React.lazy` import of the window is mounted inside `components/LazyPart.tsx` (in place of a bare
    `Suspense`): it shows nothing for the first second of loading (section 15), then says the part is loading, and when the file cannot be loaded or the part fails to draw it names
    the failure with the code `window.part_failed` and offers "Reload the window"; the rest of the window stays. A
    part that is a window over the page passes `floating` and `onClose`. In the key editor a refusal (a key two
    actions would hear together, a plain key typed in a field or everywhere, a refused reset) is drawn red with the
    stop icon; only the neutral notes (the key is already there, too many keys) are yellow (W10). The first run, the
    Models and Queue screens and the Queue panel load through it too. The Queue section has no key in section 18, so
    its rail button names none.
63. **The mode without the network is one gate, not a check per feature.** The setting `offline` is read by
    `netpolicy`: a middleware refuses (409 `offline`) every route that opens a connection (the list is
    `network_api::NETWORK_ROUTES`, tested), the download path asks before its first request, the hub's HTTP client
    refuses its connections and resolves no name while the mode is on (decision 57), and the shell does not ask the
    updater. The speed limit (`download_limit_kbps`) is one shared bucket, so the four download threads together
    stay under it, and it is 0 or at least 256: below that a 16 MB piece shared by four threads outlasts its ten
    minutes and is fetched again for ever. `/engine/select` hands the new mode and limit to the running clients at
    once. A proxy given by an IP address and a loopback address do not resolve a name; the hub's connector gate of
    decision 57 refuses those connections too.
64. **Updates are shown by the window, done by the shell.** The window has no IPC to the shell, so the shell tells
    the service (`updates::offer`, progress, failure) and gives it two hooks (check, install); the window reads
    `GET /updates`. A postponement is a week and is kept in `updates.json`; the news of a version are shown once
    (`last_seen_version`, noted silently at the first start). Engine updates are the components of the manifest the
    release replaces, offered with their size, and a held build is not offered.
65. **A swap of an engine build waits for the next start.** The library of the engine stays loaded in the process
    and Windows will not rename its folder, so "go back" stages the swap in `engines.json` and `registry::build`
    does it before anything loads the library. An update keeps the build it replaces as `<folder>.previous`
    with its revision; a build is taken only when the adapter knows its revision (`compat::update_allowed`).
66. **The report of the hub: what the pinned client cannot carry is computed and not sent.** `work_mp_steps`,
    `gpu_vram_gb`, `ram_class` and `run_place` are computed in `app/hub/extra.rs` and added to a report only in a
    build with the feature `hub-new-fields`; the feature is off until the hub's schema has them (customer point 2).
    A picture has no seconds of result, so `worked` of the client is not used: the engine seconds are counted as
    `<kind>_work_s`, and the model set goes through `used_models`. `GET /hub/outgoing` shows the report as it would
    leave, with the new fields when the build sends them, and is what "What is sent" shows.
67. **Crash codes are read afterwards.** The engine runs in the process, so a crash leaves only the line of the
    exception filter in the log; the next start reads the run before it (`failures::previous_run_crash`). A
    failure to load comes back as an error of the engine and is told by `failures::explain_engine` with the
    action (and a command for the person's Linux family). A processor under AVX2, FMA, F16C and BMI2 is refused by the host
    before the engine is touched (`cpu_unsupported`); `ART_STUDIO_EMULATE_NO_CPU=avx2,bmi2` pretends it lacks them.
68. **"Check this machine" is a job of its own kind (`benchmark`).** It runs the models that can run here at the
    nearest legal size to 512 x 512 and at most four steps, adds nothing to the library and is not counted as a
    picture in the hub. A family parameter named in `benchmark::PATH_PARAMS` is run both ways, and a value that makes
    steps 1.3 times slower is switched off for that family by `host::run_phased` wherever a request does not say it.
    Each setting is run twice and the first run is thrown away (its load time is the one reported), so a cold
    model does not look like a slow path. The check sits in Settings > Models and hardware (row L38).
69. **An engine update is an older build on the disk, found by its install record.** The engine builds are
    optional components, so the release's list of required updates never names them: `builds::pending_updates`
    finds a build whose record names another checksum (or whose files are there without a record), `installed_commit`
    reads the revision from the address in that record, and a held build is not offered. The same list feeds the
    banner, the Engines section and the postponement.
70. **An engine update is refused, not staged, while the library is loaded.** Decision 65 stages the rollback because
    the loaded library cannot be replaced; the update writes into the same folder, so it asks the engine first:
    the trait method `Engine::library_in_use` (default false; true in `SdcppEngine` after its first `load`, which is
    the first picture or check of this machine) makes `POST /engines/components/update` answer 409 `engine_in_use`
    before anything is kept, downloaded or deselected. The person restarts and updates before the first picture.
    Staging an update into a sibling folder and swapping it in `registry::build` is the later way to lift this.
71. **A check for updates that could not be made is a state of its own.** The shell reports it with
    `updates::report_check_failed`; `GET /updates` then has `progress.state = check_failed` and `checked = false`,
    so "no offer" is never read as "up to date". A failed install carries a `code` (`install_failed`,
    `no_update_found`) and the installer's raw detail; the window words both.
72. **Switching the mode without the network on stops downloads that are running.** `setup::fetch_planned` trips the
    stop flag of the pool when the mode is on and ends with code `offline`; the `.part` files stay for the next
    round, and the renewal of an expired link asks `ensure_online` first.
73. **Installing the program's update is a network route too.** `POST /updates/install` is on the offline gate, and the
    shell's `install_found` asks `network_offline` itself before it downloads the installer, so a banner raised
    before the mode was switched on cannot start a download.
74. **A picture waits for the download of its engine's build.** `Engines::checked` asks `Downloads::unfinished_among`
    (running, paused or interrupted download of a build of that engine) and refuses with `engine_updating`; a failed
    or finished download does not count. Every start of a component download goes through a gate of `Downloads`
    (`set_gate`, wired in `state.rs`): for a build of an engine it runs the start under the engines' run lock
    (`Engines::while_library_free`) and refuses with `engine_busy` (a picture is going) or `engine_in_use` (the
    library is mapped), so the Engines section, the downloads bar and a family install are all covered. The kept
    copy is made inside `Downloads::start_after`, only when the download really starts. The earlier build stays in
    place (it is copied to `.previous`) and the new one replaces its files when the download ends, which is why
    pictures wait. A download of either build blocks the engine as a whole.
75. **The hub's client in the mode without the network follows decision 57.** `hub::start` makes the client at
    every start; its turns wait until the box is ticked and the mode is off, and while the mode is on its connections
    are refused and its HTTP client resolves no name (`netpolicy::Offline`), so switching the mode on later stops it
    and switching it off lets it go on in the same run.
76. **`work_mp_steps` is an object of numbers by model set.** The spec asks for the sum of megapixels times steps
    "по набору моделей", next to `<kind>_work_s`: the field is `{ "<set id>": number }` for the day, rounded to
    hundredths. The hub admin names the client's method when the field goes on the wire (customer point 2); the
    shape is what this program computes and shows in "What is sent" until then.
77. **`<kind>_work_s` is the real sum of the engine's seconds.** The client's counter takes whole numbers, so the
    service keeps a running total per counter and adds the whole seconds it gains; a short picture is not rounded
    up to a second. The fraction not yet whole (under one second per counter) is lost when the service stops.
78. **The "check this machine" report is told in the window's language of now.** The stored report keeps its
    numbers; `GET /machine/check` renders the text again from Fluent templates, so a change of language after a
    check leaves no text in the old one. The failure line of a model keeps the words it was stored with.
79. **A build download refused because the engine's library is held says "add" for a first install.** When no
    build of that component is on the disk the refusal has the same code (`engine_busy`, `engine_in_use`) and words
    of adding the build, not of replacing files. Refusing the first install of the other backend while one is
    loaded is stricter than needed (it is a separate folder) and stays so by decision 74.
80. **Only a download that is fetching holds pictures of its engine back (replaces the "paused or interrupted" part
    of 74).** `Downloads::downloading_among` names a build while its job is `downloading` or a download thread is
    still alive after a pause (it may still publish what it finished). A paused or interrupted download publishes
    nothing until it is continued, and continuing is a new start through the gate of 74, so a library mapped in
    the meantime refuses it with `engine_in_use`. Blocking during a pause protected nothing and, in the mode without
    the network (where continuing is refused), left no way to make a local picture.
81. **A live download thread holds the ids it fetches, not the active job's.** `Downloads` keeps each live thread
    with its job id and component ids; `downloading_among` names an id of the active job while it downloads and an
    id of any live thread. A build paused while it is extracting stays held after another download becomes the
    active job or the job is forgotten, until its thread ends.
82. **A check for updates asked through the service has a round.** `POST /updates/check` answers `round`;
    `GET /updates` gives `check: { round, state }` (`checking`, `done`, `failed`). The round is marked checking
    before the shell is asked, and any answer of the shell (offer, nothing newer, failure) ends it; a check the
    shell skips in the mode without the network ends an asked round as failed with the words of that mode and
    leaves the shell's own check at start silent. The window shows "checking" while its round runs and "You have
    the latest version" when its round ends with nothing newer; an offer it found is shown even if postponed.
83. **The shell's check for updates has a time limit of 30 seconds.** `tauri-plugin-updater` sets no request
    timeout by default, so a stalled connection kept an asked round `checking` for ever. The shell sets the
    updater builder's `timeout` (a total limit on the check's request, from connecting to the end of the answer);
    the plugin builds the found `Update` with no timeout, so the download of the installer is not limited by it.
    A timed-out check ends like any failed check (`updates::report_check_timed_out`, `check_failed`, round
    `failed`) with words that name the wait, and the window offers "Check for updates" again.
84. **The working memory of a family is measured on the card** (replaces the "not measured" of decision 32 for
    two families). RTX 4090, CUDA 12 build `b0d4b74`, the real contract test of `art-engine-sdcpp` at 768×768,
    the card's used memory sampled every 100 ms and the memory before the run taken off: Krea 2 Turbo Q4_K_M
    (model 7 216 993 376 B, Qwen3-VL 4B Q4_K_M encoder 2 497 282 240 B, Wan 2.1 VAE 253 815 318 B) peaked at
    11 380 MiB, 1 874 MiB (1.96 GB) over its files; FLUX.3 Klein Q4_K_M (3 666 908 064 B, the same encoder,
    FLUX.2 VAE 336 211 292 B) peaked at 7 532 MiB, 1 333 MiB (1.40 GB) over its files. The overhead includes the
    CUDA context. Krea 2 Turbo's `work_bytes` becomes 2.0 GB; Klein keeps 1.5 GB. Larger sizes are not
    extrapolated from this: a model's plans at other sizes come from its own runs (the calibration store,
    `memory_calibrate`), and until those exist the family figure is the estimate.
85. **A plan with the weights partly off the card counts what the engine takes above its budget.** sd.cpp fits its
    weights to the `max_vram` it is given, and its CUDA context and the buffers of a run come on top. Measured on
    the RTX 4090 (CUDA 12 build, Krea 2 Turbo Q4_K_M, 768², 8 GB limit setting, NVML sampling): 418 MiB and
    389 MiB over the plan in two first runs. A model not yet run with its weights off the card is planned with
    420 MiB and 5 % (441 MiB, `peak_overrun_source: "recorded"`); once one such run of it is measured, its own
    overrun replaces the figure (`"measured"`). The figure is applied to every engine that computes on a card;
    Vulkan and Metal were not measured.
86. **A card the NVIDIA driver does not list is told integrated or discrete by its own memory.** The adapter's own
    memory is read once a process: on Windows `HardwareInformation.qwMemorySize` of the display class in the
    registry (the adapter with the most of it that is not Microsoft's), on Linux amdgpu's `mem_info_vram_total`.
    Under 2 GiB of its own it is integrated graphics (Intel UHD/Iris report 128 MiB, AMD APUs their 512 MiB to
    2 GiB carve-out): it is budgeted as half of the computer's memory with 4 GiB of that kept free (L26). From
    2 GiB on it is a discrete card (the smallest card sd.cpp can draw on has 4 GB; an APU whose carve-out is set
    above 2 GiB is then counted by its carve-out, which only makes its budget smaller): its own memory is its
    total, the 4 GiB reserve of the computer's memory does not apply. A card whose own memory the system does not
    tell (Intel on Linux, macOS) gets no card budget, as before integrated graphics was counted. Only an NVML card
    is `live`: elsewhere no peak is sampled, what other programs hold is not measured, and the NVIDIA Sysmem
    Fallback symptom is not offered.
87. **Decoding in tiles is the engine's own retry on sd.cpp, not a way out.** sd.cpp's `decode_first_stage`
    (`src/pipeline/diffusion_engine.cpp`, `backend_fit::prepare_vae_decode_retry_tiling`) retries a decode that
    failed to allocate with tiles, halving them down to 4 latent pixels, by itself. A decode out of memory that
    reaches the program has therefore already failed in the smallest tiles, and offering "decode in tiles" after it
    would be an exit that cannot help. The adapter publishes no `tiled_decode` setting, so the program offers that
    exit only for an engine that does; on sd.cpp a failed decode says `decode_too_large` (make the picture smaller)
    and offers a smaller size.
88. **The memory plans and the run journal answer together.** A plan's seconds are the engine's, else the
    calibration store's (decisions 84, 85; `time_source` `measured` or `measured_other_start`), else the run
    journal's of decision 48 (`time_source: journal`, not checked against the run, since the journal does not
    tell a run that loaded the model from one that did not). The peak of a run is sampled through the arbiter's
    probe: the driver's count of the process where it gives one (`peak_source: process`), else the card's use
    above what other programs held (`card`); a test machine's probe counts no process. The catalogue, the
    quantization a model runs with and its ways out judge the card by `Engines::card_for_choice` and
    `card_for_fit` (the memory rules, the limit setting, integrated graphics by decision 86); the first run and
    the set it offers keep `hw::card_memory` (decision 55), whose adapter is the same one decision 86 reads.
    `setup::setup_status` asks for the card with the engines as their folders hold them, without the swap of a
    staged build (decision 65), which only the start of the service makes.
89. **Engines and models are delivered by one signed catalogue, without a release of the program** (the
    customer, 23 Nov 2026: engines updated separately, models updated and added separately, as YuE2 Studio does;
    YuE2's decision `superpowers\yue2-studio\ARCH-components-2026-11-23.md`). Decision 30's document moves to
    `docs/components/1/components.json` (served by the site from `docs/` of main; `1` is the format) and gains
    `product`, `sequence` (was `revision`), `published` and `engines`: each engine's releases, newest first, with
    the protocol the adapter speaks and the builds by platform and kind of computing, and the runtimes they need.
    The engine builds and the CUDA runtime were constants of `setup.rs` and `engines/builds.rs`; now the
    download manifest, the Engines screen and the registry read them from the catalogue in use, in its order of
    preference. The document is taken only with a minisign signature of the updater key (`signature.rs`, the
    check of YuE2's `components.rs`): it carries programs every user runs. The shipped copy is checked at start;
    a fetched one is kept as it came with its `.sig` and checked again at every start; its earlier pins
    (decision 30) are kept beside it, unsigned, since they only tell an outdated copy from a stranger. The adapter
    no longer loads only its `PINS`: it takes a library of any release of the catalogue in use whose protocol it
    speaks (`art_engine_sdcpp::PROTOCOLS`, `sdcpp-c-1`), and the `PINS`. So a new build of the engine on the same
    C API, a moved address, new weights or a new set are a new signed catalogue (`scripts/publish-components.ps1`);
    a new protocol or a new kind of engine is a new adapter, a release of the program. The repository is private
    until the release (point 11), so nothing is served yet: the window says so with what to do, and the shipped
    catalogue works without the network. As YuE2 does (Fable's review, 23 Nov): each kind of computing of a
    platform comes from the newest release that has a build of it, so a release built for one platform or card
    does not take the engine away from the others; a build's release is the catalogue's `version`, not a part of
    its address (a moved or mirrored file stays the same release); a fetched document that leaves this platform
    no build of an engine the shipped one has is refused (`engine_missing`); the adapter asks for its builds each
    time (`SdcppEngine::listing`), so a new kind of computing of a newer catalogue is offered without a restart;
    and a published release never leaves the catalogue (`withdrawn` stops offering it), which the publishing
    script checks, so a build someone holds or went back to keeps loading.
90. **A new model family arrives with the catalogue too** (the customer, 23 Nov: a new backend and a new model
    without a new installer, as LM Studio's runtimes and model files). stable-diffusion.cpp needs no code per
    family: its C API takes the component paths and string options, so a family is its recipe. A family of the
    catalogue may carry `recipe` {`schema`, `spec` = the engine's recipe JSON as `recipes/*.json`, `verified` = what
    was run through the adapter before signing, `min_release`, `needs`}; the adapter asks for the catalogue's
    families each time (`SdcppEngine::recipes`) and one of them replaces a built-in family of its id; a slot the
    engine's table does not name carries its own `option`. A recipe of another schema, or one that `needs` what this
    program has not, is not run and the family says the program needs an update; a recipe whose `min_release` is
    newer than every build on the disk says the engine needs an update (releases are compared by their place in the
    catalogue, newest first, since a commit hash has no order). `verified` is kept apart from the family's `can`,
    which is what the model's authors claim; `verified` is what the adapter was seen doing. What still needs a
    release: a new kind of input of a request (a control picture, frames), a new capability or parameter of the
    window, a new protocol of the C API, a new kind of computing. The model at load keeps its family's id, not a
    place in a list that a new catalogue may reorder.
91. **A comparison grid is tasks tied by a record** (H2, H3, H4; Fable's review, 23 Nov). Each cell is an ordinary
    task of one picture, so pause, stop, continue after a restart, retry, the works and the projects are the
    queue's own; the grid keeps only `data/grids/<id>.json` (the base, the axes, the labels, the task of each cell).
    Every cell is planned before any is queued and the cells go in with the model axis outermost, so each model
    loads once; a cell that cannot be queued takes back the ones before it. One seed for every cell; a model axis
    leaves the settings that depend on the model (steps, guidance, sampler, scheduler, size, raw) to each model
    unless another axis sets them. Limits: three axes, 12 values on an axis, 256 cells, 5 fragments of a prompt
    matrix. The picture with the labels is made by the service, not the window, so an agent gets the same picture
    (`grid_image`) and it can be kept as a work: `cosmic-text` sets the labels in Onest, the window's font, built
    in, and falls back to the computer's fonts for other scripts. Deleting a grid removes its record only.

## Library originals

2026-12-18 · A single original per work. For the engine's 8-bit gray, RGB and straight RGBA
buffers, art-media dispatches directly to **one** CPU encoder. No intermediate PNG or subprocess.
The default is reversible HTJ2K in JPH (j2k 0.15), resolution-first progression: the grid can skip
reconstructing the finest levels. It still reads the compressed bytes. The library endpoint keeps
up to 48 MiB / 512 thumbnails in RAM, not a persistent derivative per size. The window requests a
browser-readable representation, not the compressed original. Live generation frames bypass all file codecs.

- [j2k comparative CPU results](https://github.com/frames-sg/j2k/blob/main/book/performance.md)
  vary by hardware and concurrency; not a promise of faster saving than every other encoder.
  Run the independent pnj2k codestream test whenever upgrading. No hardware generation is required.
- JPEG XL: zune-jpegxl modular lossless + jxl-oxide. The encoder needs at least two pixels per
  side. For a single-row or single-column new work use HTJ2K. No claim of a fixed compression ratio.
- WebP: image-webp VP8L for external readability. Preserve even RGB under zero alpha. Its size
  limit is 16384 per side; a new work beyond it uses HTJ2K. For PNG editors use the PNG export.
- Studio metadata is a base64 JSON tuple (channels, parameters, embedded recipe) in XMP
  inside a JPH/JXL XML box or a WebP XMP chunk. PNG uses iTXt. JPEG is a lossy flattened export.
  The unmodified original includes its metadata. Choose a different export without parameters to strip it.
- Changing settings affects future writes, not stored images. Conversion is explicit per selection,
  verifies decoded pixels, identity and recipe before replacing each source, and retains marks.
  PNG is retained for historical works, browser display and interchange (including ORA).
