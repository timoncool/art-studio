# Changelog

What a user can see, newest first. The format is the studios' own (`../CONTRACT.md`, "Release notes"): a section
per version with `### Added`, `### Changed`, `### Fixed`, each item starting with a bold phrase.

## Unreleased

### Added

- **Manual canvas tools:** Switch tools with the keyboard, hold Space to pan, select pixels with the rectangular marquee or lasso, and sample the foreground color from the visible canvas. Brush controls adjust size, hardness, and opacity.
- **Checked region edits:** Redraw a selection without changing pixels outside the redraw area. Edits that fail quality checks are saved separately for review with the original pixels and the check measurements.
- **Editable text as a mask or guide:** Render a reusable text mask, refine a picture with a text guide, or redraw the shaped text region while keeping the source picture and text layer intact.

### Fixed

- **Desktop updates** refresh the interface from the installed package even when files have the same size and older timestamps.
