# Frame card thumbnail design

## Inputs

A54 adds preview choices to the visual prompt card. `FrameCard.tsx` currently uses labelled selects for each group except palette, which uses swatch buttons. `frame.ts` reads and writes the phrases defined by `frontend/src/data/frame-options.json`. `palette.ts` matches the swatches of an uploaded photo, and the four-lights action uses the existing same-seed path.

## Scenario

Open Frame from the Create prompt. The group button shows its selected label and thumbnail, or its empty label. Opening a group exposes the choices below. These are planned local illustrations, with the proposed comparison shot annotated by group.

| Group and exact tile IDs | Comparison shot |
| --- | --- |
| Camera · sonyA7, canonR5, nikonZ9, leicaM6, hasselblad, alexa | Same studio still life and crop with the camera name visible. Treat each rendition as illustrative. |
| Lens · wideAngle, prime, telephoto, macro, fisheye, anamorphic, tiltShift | Street miniature from a fixed setup, with straight lines, a foreground object, and an annotated crop. |
| Focal · mm14, mm24, mm35, mm50, mm85, mm135, mm200 | Same marked position facing the miniature. The visible area shrinks as focal length increases. |
| Aperture · f14, f18, f28, f4, f8, f16 | Three objects along depth, with focus on the middle object in every tile. |
| Framing · extremeCloseUp, closeUp, mediumShot, fullBody, wideShot, aerial, lowAngle, highAngle | One subject in a room. Vary crop or viewpoint while retaining a visible framing reference. |
| Light · goldenHour, window, softbox, neon, overcast, rim, candle, moon | Same subject and composition, with the light source or direction visible in each rendition. |
| Film · portra, ektar, velvia, hp5, cinestill, polaroid | Same still life with neutrals and saturated colors, showing an illustrative treatment under each label. |
| Grade · gradeWarm, gradeCool, gradeTealOrange, gradeMuted, gradeContrast, gradeFaded, gradeVivid | Same source image and crop with one grade applied per tile. |
| Palette · palettePastel, paletteEarth, paletteNeon, paletteMono, paletteTealOrange, paletteSunset, paletteForest, paletteGold | Existing swatches remain the previews. Photo matching still selects an existing palette ID. |
| Empty choice or unavailable thumbnail | Empty remains a labelled clearing choice. A missing or failed image leaves a fixed-size neutral surface and the full option label. |

## Result

Join preview records by `(group, id)`. For each tile ID above the exact text mapping is `optionsOf(group).find(option => option.id === id).phrase`, with `null` clearing that group. Keep the preview path and provenance out of the prompt option data. Select via the existing `choose` callback, which passes the existing ID to `applyFrame`. Image loading, arrow navigation, and preview replacement leave the prompt untouched. Treat thumbnails as decorative and keep localized text labels, including the current invariant camera and lens names.

Use a named single-select listbox with selected state on each option. Focus the current option on open; arrows and Home/End move focus, Enter or Space commits, and Escape returns focus to the group button without changes. Tab exits the popup. Palette keeps its existing pressed buttons. Keep a text-only choice usable at every width. On wide Create, fit multiple tiles with clear captions; as the card narrows, use fewer columns down to one and let the popup scroll without clipping focused labels. Measure against the accepted normal and compact Create widths before fixing CSS breakpoints.

Use one first-party source scene per row of the comparison table. Before adding an asset, record its repository-relative path, owner and source scene, and whether it was studio-created or generated for this release. For generated illustrations store the generation recipe and revision; for retouched derivatives retain the source asset reference. Bundle approved thumbnails locally. No thumbnail asset or source rights have been approved by this design.

## Open checks

- Existing `promptFrame.test.ts` round-trips every option and the filled card. Add a mounted chooser test proving each supplied preview ID resolves through the same option contract, the same phrase is read after selection, Escape leaves it alone, and clearing removes only that group's phrase.
- Mount the card with a missing URL and simulated image error. Assert the named choice remains selectable and the prompt changes only on explicit selection.
- Candidate review should inspect the annotated shots, compare wide and narrow width behavior, and verify keyboard focus, selected indicators, the existing photo-palette flow, and the four-lights action before approving assets.
