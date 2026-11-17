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
44. **The mode without the network is one gate, not a check per feature.** The setting `offline` is read by
    `netpolicy`: a middleware refuses (409 `offline`) every route that opens a connection (the list is
    `network_api::NETWORK_ROUTES`, tested), the download path asks before its first request, the hub client is not
    started and its HTTP client resolves no name while the mode is on, and the shell does not ask the updater. The
    speed limit (`download_limit_kbps`) is one shared bucket, so the four download threads together stay under it,
    and it is 0 or at least 256: below that a 16 MB piece shared by four threads outlasts its ten minutes and is
    fetched again for ever. `/engine/select` hands the new mode and limit to the running clients at once.
    A proxy given by an IP address and a loopback address do not resolve a name: the hub of a person who runs the mode
    with such a proxy is the one gap, closed by not starting the client at the start of a run in the mode.
45. **Updates are shown by the window, done by the shell.** The window has no IPC to the shell, so the shell tells
    the service (`updates::offer`, progress, failure) and gives it two hooks (check, install); the window reads
    `GET /updates`. A postponement is a week and is kept in `updates.json`; the news of a version are shown once
    (`last_seen_version`, noted silently at the first start). Engine updates are the components of the manifest the
    release replaces, offered with their size, and a held build is not offered.
46. **A swap of an engine build waits for the next start.** The library of the engine stays loaded in the process
    and Windows will not rename its folder, so "go back" stages the swap in `engines.json` and `registry::build`
    does it before anything loads the library. An update keeps the build it replaces as `<folder>.previous`
    with its revision; a build is taken only when the adapter knows its revision (`compat::update_allowed`).
47. **The report of the hub: what the pinned client cannot carry is computed and not sent.** `work_mp_steps`,
    `gpu_vram_gb`, `ram_class` and `run_place` are computed in `app/hub/extra.rs` and added to a report only in a
    build with the feature `hub-new-fields`; the feature is off until the hub's schema has them (customer point 2).
    A picture has no seconds of result, so `worked` of the client is not used: the engine seconds are counted as
    `<kind>_work_s`, and the model set goes through `used_models`. `GET /hub/outgoing` shows the report as it would
    leave, with the new fields when the build sends them, and is what "What is sent" shows.
48. **Crash codes are read afterwards.** The engine runs in the process, so a crash leaves only the line of the
    exception filter in the log; the next start reads the run before it (`failures::previous_run_crash`). A
    failure to load comes back as an error of the engine and is told by `failures::explain_engine` with the
    action (and a command for the person's Linux family). A processor under AVX2, FMA, F16C and BMI2 is refused by the host
    before the engine is touched (`cpu_unsupported`); `ART_STUDIO_EMULATE_NO_CPU=avx2,bmi2` pretends it lacks them.
49. **"Check this machine" is a job of its own kind (`benchmark`).** It runs the models that can run here at the
    nearest legal size to 512 x 512 and at most four steps, adds nothing to the library and is not counted as a
    picture in the hub. A family parameter named in `benchmark::PATH_PARAMS` is run both ways, and a value that makes
    steps 1.3 times slower is switched off for that family by `host::run_phased` wherever a request does not say it.
    Each setting is run twice and the first run is thrown away (its load time is the one reported), so a cold
    model does not look like a slow path. The check sits in Settings > Models and hardware (row L38).
50. **An engine update is an older build on the disk, found by its install record.** The engine builds are
    optional components, so the release's list of required updates never names them: `builds::pending_updates`
    finds a build whose record names another checksum (or whose files are there without a record), `installed_commit`
    reads the revision from the address in that record, and a held build is not offered. The same list feeds the
    banner, the Engines section and the postponement.
51. **An engine update is refused, not staged, while the library is loaded.** Decision 46 stages the rollback because
    the loaded library cannot be replaced; the update writes into the same folder, so it asks the engine first:
    the trait method `Engine::library_in_use` (default false; true in `SdcppEngine` after its first `load`, which is
    the first picture or check of this machine) makes `POST /engines/components/update` answer 409 `engine_in_use`
    before anything is kept, downloaded or deselected. The person restarts and updates before the first picture.
    Staging an update into a sibling folder and swapping it in `registry::build` is the later way to lift this.
52. **A check for updates that could not be made is a state of its own.** The shell reports it with
    `updates::report_check_failed`; `GET /updates` then has `progress.state = check_failed` and `checked = false`,
    so "no offer" is never read as "up to date". A failed install carries a `code` (`install_failed`,
    `no_update_found`) and the installer's raw detail; the window words both.
53. **Switching the mode without the network on stops downloads that are running.** `setup::fetch_planned` trips the
    stop flag of the pool when the mode is on and ends with code `offline`; the `.part` files stay for the next
    round, and the renewal of an expired link asks `ensure_online` first.
54. **Installing the program's update is a network route too.** `POST /updates/install` is on the offline gate, and the
    shell's `install_found` asks `network_offline` itself before it downloads the installer, so a banner raised
    before the mode was switched on cannot start a download.
55. **A picture waits for the download of its engine's build.** `Engines::checked` asks `Downloads::unfinished_among`
    (running, paused or interrupted download of a build of that engine) and refuses with `engine_updating`; a failed
    or finished download does not count. Every start of a component download goes through a gate of `Downloads`
    (`set_gate`, wired in `state.rs`): for a build of an engine it runs the start under the engines' run lock
    (`Engines::while_library_free`) and refuses with `engine_busy` (a picture is going) or `engine_in_use` (the
    library is mapped), so the Engines section, the downloads bar and a family install are all covered. The kept
    copy is made inside `Downloads::start_after`, only when the download really starts. The earlier build stays in
    place (it is copied to `.previous`) and the new one replaces its files when the download ends, which is why
    pictures wait. A download of either build blocks the engine as a whole.
56. **The hub stays off for a whole run that started in the mode without the network.** `hub::start` does not start
    the client then; switching the mode off does not start it, the next start does.
57. **`work_mp_steps` is an object of numbers by model set.** The spec asks for the sum of megapixels times steps
    "по набору моделей", next to `<kind>_work_s`: the field is `{ "<set id>": number }` for the day, rounded to
    hundredths. The hub admin names the client's method when the field goes on the wire (customer point 2); the
    shape is what this program computes and shows in "What is sent" until then.
58. **`<kind>_work_s` is the real sum of the engine's seconds.** The client's counter takes whole numbers, so the
    service keeps a running total per counter and adds the whole seconds it gains; a short picture is not rounded
    up to a second. The fraction not yet whole (under one second per counter) is lost when the service stops.
59. **The "check this machine" report is told in the window's language of now.** The stored report keeps its
    numbers; `GET /machine/check` renders the text again from Fluent templates, so a change of language after a
    check leaves no text in the old one. The failure line of a model keeps the words it was stored with.
60. **A build download refused because the engine's library is held says "add" for a first install.** When no
    build of that component is on the disk the refusal has the same code (`engine_busy`, `engine_in_use`) and words
    of adding the build, not of replacing files. Refusing the first install of the other backend while one is
    loaded is stricter than needed (it is a separate folder) and stays so by decision 55.
61. **Only a download that is fetching holds pictures of its engine back (replaces the "paused or interrupted" part
    of 55).** `Downloads::downloading_among` names a build while its job is `downloading` or a download thread is
    still alive after a pause (it may still publish what it finished). A paused or interrupted download publishes
    nothing until it is continued, and continuing is a new start through the gate of 55, so a library mapped in
    the meantime refuses it with `engine_in_use`. Blocking during a pause protected nothing and, in the mode without
    the network (where continuing is refused), left no way to make a local picture.
62. **A live download thread holds the ids it fetches, not the active job's.** `Downloads` keeps each live thread
    with its job id and component ids; `downloading_among` names an id of the active job while it downloads and an
    id of any live thread. A build paused while it is extracting stays held after another download becomes the
    active job or the job is forgotten, until its thread ends.
63. **A check for updates asked through the service has a round.** `POST /updates/check` answers `round`;
    `GET /updates` gives `check: { round, state }` (`checking`, `done`, `failed`). The round is marked checking
    before the shell is asked, and any answer of the shell (offer, nothing newer, failure) ends it; a check the
    shell skips in the mode without the network ends an asked round as failed with the words of that mode and
    leaves the shell's own check at start silent. The window shows "checking" while its round runs and "You have
    the latest version" when its round ends with nothing newer; an offer it found is shown even if postponed.
64. **The shell's check for updates has a time limit of 30 seconds.** `tauri-plugin-updater` sets no request
    timeout by default, so a stalled connection kept an asked round `checking` for ever. The shell sets the
    updater builder's `timeout` (a total limit on the check's request, from connecting to the end of the answer);
    the plugin builds the found `Update` with no timeout, so the download of the installer is not limited by it.
    A timed-out check ends like any failed check (`updates::report_check_timed_out`, `check_failed`, round
    `failed`) with words that name the wait, and the window offers "Check for updates" again.
