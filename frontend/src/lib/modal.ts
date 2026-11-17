const MODAL = '[aria-modal="true"]';
const VIEWER = ".lx-overlay";
/** Marks a window the picture viewer opens over: it stays mounted under the viewer and must not block the palette. */
export const UNDER_VIEWER = "data-under-viewer";

/** Whether a modal window is open. With `overViewer` the picture viewer and the windows marked as under it are skipped, since the palette opens over the viewer. */
export const modalOpen = (overViewer = false, root: ParentNode = document): boolean =>
  root.querySelector(overViewer ? `${MODAL}:not(${VIEWER}):not([${UNDER_VIEWER}])` : MODAL) !== null;
