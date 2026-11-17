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
