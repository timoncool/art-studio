const MODAL = '[aria-modal="true"]';
const VIEWER = ".lx-overlay";

/** Whether a modal window is open; the picture viewer counts unless `overViewer`, since the palette opens over it. */
export const modalOpen = (overViewer = false, root: ParentNode = document): boolean =>
  root.querySelector(overViewer ? `${MODAL}:not(${VIEWER})` : MODAL) !== null;
