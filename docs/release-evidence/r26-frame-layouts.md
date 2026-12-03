# Stage-one Create layouts and panel rails

## Inputs

The W1 and W2 stage excerpt and SCREENS §1 define the Create preset, custom tabs, and two panel rails. Edit starts when a person opens an image. Its canvas and layers layout belongs to stage 5.

`LayoutTabs.tsx` renders the tablist and its `data-tab-changed` indicator. `layouts.ts` stores active and custom layouts under `art-studio:layouts`. `framePanels.ts` registers `create.settings`, `create.tasks`, and `help`; the Create and frame stores keep their panel visibility. `Rail.tsx` is the app navigation rail. The proposed Create rail controls use the existing panel labels and stay inside Create.

## Scenario

| Scene | Expected behavior |
| --- | --- |
| Built-in Create | Open Create. Preview occupies the centre, creation settings have a left rail control, and the task and result feed has a right rail control. Help keeps its existing frame control. |
| Both rails | Open and resize settings and the task feed independently. Collapse each through its rail button and reopen it. Each returns to its prior dock width with the draft, result selection and task filter preserved. |
| Detach and return | Undock settings and the feed, move them to distinct positions, and dock them again. Each returns to its own rail and dock width. A later detach recalls that panel's last floating position. |
| Custom layout | Save a named tab, change a panel's open state or placement, and verify the dirty dot. Restore the saved layout, then use Undo to recover the pre-restore arrangement. Content and selection stay in the same stores. |
| Tabs and keys | Select Create and saved tabs by click or Alt+1…4. Empty slots do nothing. An editable field retains its text, caret and shortcut handling. Arrow keys move focus within the tablist. |
| Restart and narrow window | Reopen the last saved layout after restart. Shrink the window until a dock no longer fits, then widen it again. Its control stays reachable and its saved width returns. Every floating panel keeps a reachable title bar after resize. |

## Result

Keep the existing panel IDs and use one mounted host per panel keyed by ID. The Create store owns draft, task feed and result selection. The frame owns help. Layout activation changes host visibility and presentation, while leaving the panel contents in place. Prefer moving the same DOM host with grid placement or positioning. For any move that changes DOM identity, verify state from the stores and move focus to the panel's control if the active item becomes hidden.

Extend the presentation snapshot in `layouts.ts` to include dock or floating placement, last expanded dock width and floating coordinates by registered ID. Retain the existing boolean visibility format on read. Older snapshots supply only the fields they recorded, and an absent ID keeps its current presentation. Keep the built-in Create preset immutable. Compare the current presentation against the saved fields for the dirty dot and apply snapshot plus active tab together when restoring or undoing. Save widths after a resize completes. Apply size limits when displaying a panel so a narrow viewport never overwrites its saved wide-window width.

`useFloatable.ts` provides existing viewport and zoom clamps and persists per-key coordinates under `fl:<key>:pos`. Reuse its positioning behavior with distinct keys or have the host supply it from the snapshot. Keep a single writer for geometry. Under a narrow breakpoint, open the same host in an overlay reachable from its rail control and restore focus to that control on close. Keep preview visible when the overlay is closed.

Stage the work in bounded changes:

1. Layout persistence and tests in `layouts.ts`, `framePanels.ts`, `LayoutTabs.tsx` and the existing frame layout and keyboard tests.
2. Create host placement in the Create screen, `Panel.tsx`, `Strip.tsx`, `create.css` and `useFloatable.ts`, with mounted host coverage. Reuse `Strip.tsx` and its task actions instead of implementing a second feed. The app navigation rail keeps its route controls.

`frameLayouts.test.ts` covers persistence and layout operations, `frameKeys.test.ts` covers physical key slots and editable targets, and `frameWindow.test.ts` covers layout switching, dirty state and tab navigation. Extend the static and mounted suite for legacy snapshot reads, independent panel IDs, retained content and reversible geometry. Actual window geometry and pointer behavior need the separate candidate check below.

## Open checks

| Candidate GUI check | Evidence to capture |
| --- | --- |
| Default and custom arrangements | Create preview plus both rail controls, then activated custom tab and dirty-dot transitions. |
| Both hosts across collapse, resize and detach | Reachable controls, same task filter and selection, retained widths and distinct float positions. |
| Restart and narrow fallback | Previous saved tab and geometry after restart, reachable float handles after shrinking, restored dock widths after widening. |
| Editable focus and keyboard | Alt+1…4 works outside input, editable focus stays put inside input, and keyboard can reopen an independently collapsed panel. |

The stage-one check ends at Create. Open-image canvas and layers are reserved for stage 5.
