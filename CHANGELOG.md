# Changelog

What a user can see, newest first. The format is the studios' own (`../CONTRACT.md`, "Release notes"): a section
per version with `### Added`, `### Changed`, `### Fixed`, each item starting with a bold phrase.

## 2026-12-20 — 1.0.0

### Changed

- **Community models.** The signed catalogue now delivers featured fine-tunes and previews without an app update. Use the installed base automatically or choose a different one in My models when the author specifies it. The engine checks compatibility at load time instead of requiring identical tensor names and shapes.
- **Readable descriptions.** Model pages, installed files, LoRA details and assistant replies now display Markdown headings, emphasis, lists, links and tables.
- **OpenRouter generation and editing.** Choose local or cloud separately for each stage. The model picker uses the provider’s input schema to show supported controls. For masked edits the studio composites the patch onto your source, keeping pixels outside the mask and blend area intact.
- **Library and export.** Expand a prompt stack in place, compare two pictures from thumbnails and copy a prompt from the preview. Export by date, folder or search in the original format, PNG, WebP or JPEG. Follow progress in the floating downloads panel.
- **Finding components.** Search within grouped downloads, change the Hugging Face mirror under Network and manage engine updates under Engines.

- **Queue at a glance.** A slim colour strip marks job status. Long prompts no longer squeeze operation names into vertical text.
- **Model browser.** The list of families uses the available height. On Civitai, bases without a matching filter can be searched by name.
- **Seven optional quants and four speed adapters.** The catalogue adds seven optional GGUF choices across Ideogram 4.6, Qwen Image 2.1 / Turbo and MiniMax H3, plus three- and four-step LoRAs for Krea 2 Turbo and MOSS Image SFT. Automatic model selection is unchanged.
- **Resume from the latest picture.** A fresh window shows the newest available picture. Opening an inpainted result no longer prompts you to reload models. Restore the last mask without running a new job.

- **Random prompts.** Edit `prompts/examples.txt` in the studio data folder, one UTF-8 prompt per line. Rolls read the latest file, without restarting the studio.
- **Spot removal.** MI-GAN restores the brushed area on a new layer, indicates the first load and keeps pixels outside the brush intact. Undo restores the original stack.
- **One inspector.** Switch between generation and editing on the right, or detach individual sections. The toolbox has one handle to move or dock it.
- **One send button.** The pencil picks the current composite without submitting it. Generation and inpainting use the same sparkles button.
- **Live preview.** An open quick editor no longer covers incoming frames while a job is running.
- **Detector refresh.** A replaced graph or changed preset invalidates stale reports before they reach the library.

- **Model defaults.** The catalogue and its quantization choices show the active generation profile, including the correct steps and guidance for Qwen Omni.
- **Editing a selection.** The prompt stays below the canvas by default. Undock it to place it over the image, or dock it again without losing keyboard focus.
- **Selection controls.** Choose Auto, CUDA, CPU or optional Vulkan for supported image encoders. Hover previews stay out of the library; click to select, adjust the outline, recolour it or resize it from a corner.
- **Spot healing.** Repair small defects from nearby texture on a separate layer with one-step undo.
- **Masked edits.** Adjust crop resolution, padding, feathering, steps and strength. Restore a mask without generating again, or accept the result as a layer and draw the next mask on the edited picture.
- **Library shortcuts.** Filter by model or tag from a picture, and pick a popular colour without opening the manual colour picker.
- **Queue cleanup.** Clearing completed generations keeps errors, cancellations and mixed results.
- **Memory between jobs.** Local models are released when the queue empties by default. Keep a model ready for the next job by choosing a retention interval or pinning it.
- **Full editor updates** can now arrive independently through the signed component catalogue.

- **Object selection** prefers SAM 2.1 Tiny on CUDA when its complete verified model is installed. Existing EdgeTAM installations continue to work.

### Added

- **Generation sounds.** Orbit signals submission, completion and errors. Under Settings → Language and look → Notification sounds, adjust the volume, replace each sound or turn them off.
- **Catalogue tools for agents.** The built-in assistant and external MCP clients can search for LoRAs, compare popularity and inspect example images and prompts when available. HTTP clients can discover request fields at `/api/openapi.json`.

- **Full editor.** Open a full miniPaint editor over the studio from a picture's menu: it installs on first use as a separate downloadable component, follows the studio theme and language, and returns to the studio.
- **Cutout modes.** Cut an object into its own layer and leave a transparent hole in the layers below, or cut and fill the hole with the chosen background colour, like Photoshop's cut and fill; the background colour sits beside the brush colours.
- **Refine the edited canvas.** A clear button in the composer row, next to the main launch button, sends the current edited canvas to img2img with the form's prompt and starts the refinement at once.
- **Picture selection.** The selection tool selects the clicked or boxed object as a tinted silhouette, selects what a typed word names (SAM 3), and works on an edited canvas using the current composite.
- **Copy picture and delete layer.** Copy the picture to the clipboard from the picture menu, the viewer or the command palette; layers can be deleted from the Layers panel.
- **Semantic search.** Search the Library by the meaning of a phrase with the local text encoder; the toggle sits in the search bar and is saved with saved searches.
- **Artifact filters.** Filter the Library by overexposure, underexposure, oversaturation, blur, noise, compression artifacts, low contrast and odd colour, with preset chips and saved searches.
- **Canvas editor in place.** Edit a document where the picture is shown, in the Stage or inside the viewer, without leaving it. Cut the selection out to a new layer and resize it with corner handles, type text directly on the canvas, and send cutouts to img2img.
- **Upscaler models.** Upscale with an installed ESRGAN or MoSR model from the OpenModelDB catalogue (search, install, tile size and overlap), keeping transparency and the exact target size.
- **Inpainting on any model.** Models without a native mask inpaint and edit through a tiled img2img pass with the same selection and blending.
- **Voice recognition packs.** TinyASR packs for Russian and English install on first use with pause and resume, a download progress widget and a pack choice in Settings.
- **Image detector.** Optional local detection of new pictures: rating level, categories, facet tags, signals, boxes and a 512-number vector in the Library, with model and preset assets updated from the signed component catalogue and switches in Settings. The detector classifies only; it does not hide, block or moderate.
- **Detector presets.** Copy the active detector preset into your own (`user-*.json`), choose it in Settings, and roll back the signed preset pack or user preset versions to their previous files.
- **Detector limits.** Set how many detector tags and boxes are kept per picture in Settings; the limits override the active preset.
- **Detector runs on demand.** Queue one work or every work that has no detector report yet for detection, from Settings or MCP (`work_detect`, `library_detect`).
- **Full library rescan.** Settings can queue every work in the Library for detection with the active detector models and preset (`POST /library/detect {all:true}`, MCP `library_detect {all:true}`); the detector worker pool runs several works in parallel and Settings shows scan progress.
- **Custom detector labels and several presets.** A user preset can define label sets such as animals (sheep, dog, cat) or colours (white, black, red) scored against each picture by MobileCLIP text prompts, edited in Settings. Extra presets can run beside the primary preset: every work is scanned by all active presets, each report is kept per preset, Details shows them separately and Library filters, tags and similar works use their union.
- **Detector workers.** The detector pool now runs one worker per physical CPU core, each with a single-threaded ONNX session and no spin-wait, bounded by half of free memory; a full rescan uses the whole CPU.
- **Ready-made detector presets.** Seven built-in presets ship with label clouds: Style & medium, Photorealism, Anime, Subject, Lighting, Palette and Framing. Each label is matched by several MobileCLIP text prompts; a ready preset can run beside the primary one or be copied into a user preset and tuned.
- **Queue cleanup.** Clear errors and clear all actions sit beside clear finished in the Queue; active tasks and pictures already made stay intact.
- **Library layout.** Search, filters, saved searches and the gallery are grouped by task: search and help in one bar, tabs and filter counts in the next, compact quick actions, and results with sort and gallery settings on the right. Saved searches, gallery settings and colour open as overlays instead of pushing the gallery, and the filter drawer carries every filter.
- **Library quick cleanup.** One-click presets for duplicates (delete extra copies of one group or across all groups while keeping one), low detector quality, low AI score, low technical score, 18+ and unreviewed works. Cleanup presets select the matched works so the batch delete bar opens at once, and deletion keeps its Undo window.
- **Detector navigation.** Rating, category and tag clouds with live counts, clickable detector chips inside a work's details, detector filters and quality-score sorting in the Library, and similar works by detector vector.
- **Ideogram zones.** Draw, move and resize regions on a photo or an existing work, write a separate prompt or lettering for each and reopen the layout from the prompt on 4.0 and 4.6. On 4.6 the photo is attached as a reference; on 4.0 it stays a tracing underlay. The prompt stays a readable scene description with a zones list, optional style fields and a Configure action instead of raw JSON, and can be converted back to plain text.

- **Generation recovery.** Finish the current image, stop immediately, or reset only the isolated SDCPP runtime if native code stops responding. The window and unrelated queued work stay open.
- **Creation workspace.** A quick gallery, adjustable panels, stable model covers and inline quality presets keep controls close to the artwork.

- **Library originals:** Save new works as lossless HTJ2K (default), JPEG XL or WebP. Convert selected originals after verification or export copies to a folder or ZIP, including PNG and JPEG for compatibility.
- **Batch downloads:** Download a PNG grid of the results on demand. Enable local technical measurements to sort new works by detail.
- **Generation previews:** See actual frames from the engine instead of simulated noise. Choose preview settings and optionally save the progress as a GIF.
- **Hugging Face:** Browse Ideogram 4.6 dev derivatives. Checkpoint searches by base now include fine-tunes and merges alongside quantized files. Browsing is not a guarantee of generation support.
- **Discuss an image:** Reopen a generation’s conversation in the library. Completed text pairs are stored locally, separately from the original image and recipe. You can clear the discussion or return to general chat.
- **Library color search:** Filter generated images by swatch or hex value and save the tolerance with the view.
- **Pose references:** Pick a skeleton, adjust joints and add the rendered image to the generation references.
- **Animation previews:** Request up to 120 consecutive frames in one MCP call, including audio-driven values and exact playback times.

### Fixed

- **Cloud requests.** Automatic OpenRouter seeds now fit a 32-bit signed integer for generation, grids and masked edits. A provider refusal no longer sends you looking for missing local weights.
- **Video memory.** Model cards, download prompts and grid plans use the same units as the hardware monitor. Download sizes still use decimal units.

- **Report language.** The report form uses the language of its own window, even when another window checks for news.
- **Complete model list for agents.** MCP returns the full structured catalogue and generation recipe even when the text preview is shortened.
- **Restoring from the recycle bin.** A new picture with the same filename as a discarded work no longer triggers a false recovery error on every launch.
- **Image comparison.** The two pictures now show their actual settings in all six interface languages.
- **Component search.** You can type while the model list loads. The results keep your query.
- **Generation requests** show immediate feedback and reject duplicate submissions while keeping the queue available after acknowledgement.
- **Editor panels** no longer squeeze tool settings down to an empty header when a document has many layers. The layer list scrolls independently.
- **Opening a picture** restores the selected frame and series rather than the first gallery item. A compact gallery closes when a picture is selected.
- **Voice input** keeps the active model in place during recording and transcription. A delayed result cannot replace a different project's prompt.
- **Detector updates** release idle workers and invalidate cached search embeddings when model or tokenizer files change.
- **Canvas cutouts** preserve original layers and group the cut and fill into one undo step.
- **Detector presets and library search** retain indexed reports, reset filters consistently and protect marked copies during duplicate cleanup.
- **Tiled model upscaling** keeps details aligned across odd overlaps and checks intermediate dimensions before allocation.
- **Queue history** asks before clearing resumable work and rejects malformed cleanup requests.
- **Object selection** reuses SAM 3 image features across text prompts and accepts edited inputs through MCP.

- **EdgeTAM selection.** The selection now covers the whole clicked or boxed object with a filled silhouette: the vision encoder runs in full precision, because the quantized one returned broken fragment masks.
- **Voice dictation.** Stopping the microphone now waits for the recording file to be finalized, so real speech is transcribed instead of reporting that no speech was detected; the dictation control is a single microphone icon, and recording shows a live level pill with timer and cancel.
- **Upscaler on its own.** Upscaling with an installed ESRGAN or MoSR model now runs in the engine worker without loading a generation model, and native console progress no longer corrupts the worker channel.
- **Strength control.** The refine strength slider moves in whole percents up to the model's maximum and matches its number field for every step count.
- **Upscaler files.** Installed OpenModelDB upscaler files are recognised as usable by the standalone upscaler.
- **Generation statistics.** Confirmed Ideogram 4.0 refusal notices and incomplete batches no longer count as completed work in Hub or contribute timing samples.

- **Installed LoRAs.** The picker recognises optional catalogue adapters by exact file hash and size, and uses their model family and display name when unambiguous.

- **LoRA search.** When Civitai cannot filter by the selected base, the picker switches to Hugging Face with the same model and LoRA filter.

- **Library review.** Filter chips now name the same groups as the picker. Trash is a filter, not a command to discard a picture.

- **Quick gallery.** Keep the collapse control on the same row as the title in narrow and detached panels.

- **Reference cards.** Keep crop sizes together and let reference roles and actions fit narrow settings panels.

- **Local SDCPP builds.** Recognize the VAE cancellation fix in e018b8b without losing joint batches or access to compatible Ideogram recipes.

- **Ideogram 4.0:** Report known 880×1184 safety notices as failed generations instead of adding them to the library.
- **Ideogram 4.0 at 1024×1024:** Report the same safety-filter notice when the model renders it at 1024×1024 instead of saving it as a finished picture.
- **Progress recordings:** Keep every step of runs up to 35 frames at 1024 and 1184 px in the saved animation instead of thinning them to 24 or 17 frames.
- **Creation:** The reference count reflects the layer switch without losing individual settings. The floating gallery follows its measured width.
- **Library:** Long grids render nearby rows rather than every loaded image. Hover previews close when their tile leaves the grid.
- **Studio connection:** Brief delays and waking the computer no longer count as repeated failures. Reconnect without reloading an open workspace.
- **Plugins:** Recheck declarative action permissions and validate Animation frame order, dimensions and exact timestamps before returning a preview.

- **Project copies:** Finishing a copy no longer switches away from a newly opened project or borrows its settings.
- **Idle models:** Recheck inactivity while holding the engine lock so a fresh run cannot lose its model to an earlier idle check.
- **Model trigger words:** Keep trigger words and report malformed external sidecars when an installed model has its own metadata. Match recorded word frequencies regardless of case and surrounding Unicode whitespace while preserving the original prompt spelling.

## 2026-12-06 — 0.0.1

### Added

- **Cross-platform engine catalogue (`ffc9d39`):** Install and update Windows (CUDA 13, CUDA 12, Vulkan, CPU), Linux (CUDA 13, CUDA 12, Vulkan, CPU) and macOS Apple Silicon (Metal + M1/M2-M3/M4 CPU) stable-diffusion.cpp engine builds with runtime CPU dispatch (`GGML_CPU_ALL_VARIANTS`, XCR0 check), `sd-ggml` symbol isolation and independent signed model catalogue updates (19 model families, 12 curated sets, Q4–Q8 quantizations).
- **Prompt Builder & domain presets:** Rename Frame to Builder with 6 domain presets (Photo & Camera, Portrait & Characters, Interior & Furniture, Architecture, Product & Advertising, Illustration & Art), custom preset creation/editing, and one-click import from installed wildcards.
- **Online wildcard & style pack import:** Download and install wildcard and style packs directly from ZIP archives (with zip-slip protection), GitHub repositories, Hugging Face, and Civitai `Wildcards` search.
- **Direct Image & quick-count controls:** Attach reference or img2img input images directly via the `Image` button in the Composer and pick `×1`, `×2`, or `×4` quick-count pills right beside Generate.
- **Library calendar-date grouping & streamlined header:** Group recent Library works by calendar date (`Today`, `Yesterday`, date), hide the intrusive project chip in the header, keep Model Picker cards clean without raw filesystem paths, and link updated donation options in About.
- **Built-in VLM Assistant & Agent (MCP) mode:** Local multimodal assistant (`Qwen3.5-4B` Q4_K_M + vision projector, zero-copy reuse of already downloaded Qwen3-VL/Qwen3.5 encoders, automatic VRAM handoff with image generation) alongside `Agent (MCP)`, OpenRouter and external OpenAI-compatible providers for live prompt improvement, translation, image description, tag extraction and studio tool execution.
- **Local voice prompt dictation:** Native microphone capture (`cpal`) and local speech recognition (`transcribe.cpp` + Parakeet TDT v3 Q8_0, shared with Speech Studio and Dub Studio) directly in Create and Home with live level meter and one-click install.
- **Model browser catalogs:** Browse and search real listings from CivArchive, ModelScope and OpenModelDB alongside Civitai and Hugging Face.
- **Color palette search:** Filter the Library by dominant color swatches through the interface, REST API and MCP.
- **Dual workspace rails:** Keep creation tools on the left rail and result/task panels on the right rail, with compact icon rails on narrow screens.
- **Colour adjustments:** Preview and apply non-destructive colour adjustments on canvas layers.
- **Preview comparison:** Compare two retained generation preview frames while their exact frame data is available.
- **Seeded Library order:** REST and MCP can page through a repeatable random order using the same seed and filters.
- **Random Library order:** Choose a random order in the Library and save that order with a search to revisit it later.
- **Exact image duplicates:** Review groups of pixel-identical images by project in the Library, using the current search and filters.
- **Saved Library searches:** Save a search and restore its query and filters together. The field includes examples for expressions, dates, seeds and sizes.
- **Canvas text fonts:** Choose from the families the renderer can use. Open an existing text layer with its original family name intact.
- **Saved scenario definitions:** Browse saved scenarios and their steps. Create and update definitions through REST and MCP.
- **Upscale tools:** Queue Fast, Detail or tiled Huge enlargement through the service and MCP. Detail selected regions from precomputed YOLO detections and keep the source work intact.
- **Reference sizing:** Choose Fit to scale a reference to the selected size, or Extend canvas to keep its scale at full detail and add plain margins.
- **Effective prompt length:** See the character count of a composed sample with the active styles and LoRA triggers. The prompt panel shows when the encoder's token budget is unavailable.
- **Project canvases:** Open a library image in a layered editor, return to earlier revisions and import or export layered OpenRaster files. The library image stays intact.
- **Brightness and contrast:** Preview an adjustment and save it on a separate layer. The original layer stays intact.
- **Pose tools:** List and render pose presets as PNG through the service and MCP. Import and export OpenPose or VRM pose data.
- **Studio status:** The status bar shows the number of gallery works and the open project's save state. Select the gallery count to open the Library.
- **Library gallery preferences:** Choose a thumbnail size and switch between square crops and original proportions. The Library remembers your choices.
- **Source work:** Open a result's original picture from the viewer details.
- **Library slideshow:** Play the open set of local pictures in order and pause from the viewer toolbar.
- **Exact Upscale replay in the Library:** Queue a saved Upscale again from its viewer using the recorded recipe.
- **Library search and selection:** Find works by prompt text and filter by rating, model, action, date or project. Select several results to rate, download or move them to the trash together. Undo a move from the Library.
- **Search in Create:** Find past works by prompt text or filter while keeping queued and running tasks in view.
- **Model-specific settings:** Create shows the controls declared by the selected model and identifies required references and masks before launch.
- **Region editing on the canvas:** Select an area, choose a contextual edit and review the generated variants before accepting one as a new layer.
- **Vision tools for offline editing:** Select objects by clicks, a box or text, create background masks, and reuse a project's relative depth map. Available in debug builds with the CPU fixture enabled; live vision models are not yet available.
- **Measured runs and live activity:** See generation times, measured peak VRAM, and the settings the engine actually used. Compare medians by model, quantization and installed engine build, or filter live activity by source and level. New pictures and runs record the build that made them.
- **Checked region edits:** Redraw a selection without changing pixels outside the redraw area. Edits that fail quality checks are saved separately for review with the original pixels and the check measurements.
- **Editable text as a mask or guide:** Render a reusable text mask, refine a picture with a text guide, or redraw the shaped text region while keeping the source picture and text layer intact.

### Fixed

- **Complete scenario data for agents:** MCP keeps the full bounded definition of a saved scenario when its readable response is shortened.
- **Canvas result origin:** Reopening a saved Canvas preserves the source and region of an accepted generated layer.
- **Upscale recovery:** A saved setup can be edited before retrying, and settings for a different source are refused.
- **Create plan:** The displayed Grid plan refreshes when the Avoid prompt changes.
- **Search keyboard focus:** Removing a filter chip keeps focus on a remaining chip or the search field.
- **LoRA selection:** If the active model changes before an add, the picker keeps the current stack and explains the refusal.
- **Library viewer:** Changing duplicate groups or filters discards an older work read. Retrying details for a picture starts one request.
- **Canvas Smart Select:** Text and depth controls stay available when the service only supports those modes. Empty or outdated results keep the existing selection.
- **Modal keyboard focus:** Tab stays in confirmation and settings dialogs. A destructive confirmation opens with focus on Cancel.
- **First-run download size:** The setup strip shows the download size and available disk space before a user starts a download.
- **Queue controls:** On narrow screens, the queue actions have larger touch targets.
- **Read errors:** A failed model status or Library details read shows a localized message. Retrying scenario details keeps focus in the scenario.
- **Canvas region results:** Extend the visible canvas while preserving the source layers, transparency and one-step undo. Canvas keeps the result and its clearing mask together.
- **Queue messages:** Keep the latest action's refusal visible when the queue reconnects or an older action finishes.
- **Scenario order:** Keep the list in registry order after renaming a scenario.
- **Similar prompts:** Return keyboard focus to the originating control when closing results.
- **Model access:** The prompt guide distinguishes the downloadable Krea 2 Turbo quant from the gated original weights. Failed component downloads show where to check access and terms.
- **Queue cancellation:** A restored task that starts while cancellation is in flight shows that it will stop after the current picture.
- **Missing model files:** After restoring a missing file, retry the generation check with the same prompt.
- **Canvas fit:** The document fits in the visible workspace with the inspector open, and the toolbar displays the current zoom.
- **Closing the studio window:** Art Studio waits for canvas changes to be saved. If the current stroke or a save needs attention, the window stays open.
- **Generation progress:** See available time estimates in the viewer, launch control and queue. A failed or cancelled next result leaves the previous picture available.
- **Interrupted downloads:** Open Network settings from a download stopped by offline mode and resume the same download.
- **Model download queue:** Stop active and queued downloads as a group. Models keeps completed entries and shows when it is saving model information. If the active download changes before you confirm, reopen the confirmation to stop the new queue.
- **Pausing model downloads:** Models pauses the selected download by its ID. After a busy response to Resume, Models refreshes the queue and keeps the refusal visible.
- **Style previews:** The picker shows a picture when its model matches the model selected in Create.
- **Image sizing:** The size menu starts with published Krea 2 Turbo and FLUX.3 Klein presets. Whole-image edits without an explicit size keep source proportions within about 4 MP and the model limits.
- **Library viewer:** Keep the open image during refresh. After deletion, move to the next available image. When the window narrows, the image stays centered and the details panel folds away.
- **Fullscreen through MCP:** The desktop shortcut and MCP control the same window. MCP reports the fullscreen state after the switch.
- **Narrow workspace:** The header keeps core commands reachable and moves secondary actions into More. The Create form wraps its controls and keeps the prompt and launch button usable.
- **Create results:** The current image and its actions remain available while the next task runs. A finished result replaces it once saved.
- **Resource monitor:** View hardware readings during first run and from Settings. The setup status line also shows the device and loaded model.
- **Keyboard shortcuts:** Reset one action or all shortcuts and undo the reset. The Create settings panel shows the current Help shortcut.
- **Model status:** The model list and Create show the selected model's fit and explain missing components or compatibility restrictions.
- **Command palette:** Closing it restores keyboard focus to its opener or keeps the focus set by the selected command.
- **Desktop updates** refresh the interface from the installed package even when files have the same size and older timestamps.
- **Negative prompts at CFG 1:** The Create form explains why the engine ignores the negative prompt and keeps the text for when guidance changes.
