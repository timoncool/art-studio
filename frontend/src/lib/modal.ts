const MODAL = '[aria-modal="true"]';
const VIEWER = ".lx-overlay";

/** Whether a modal window is open. With `overViewer` the picture viewer and every window it covers are skipped, since the palette opens over the viewer; only windows opened after it count. */
export const modalOpen = (overViewer = false, root: ParentNode = document): boolean => {
  const all = Array.from(root.querySelectorAll(MODAL));
  if (!overViewer) return all.length > 0;
  const viewer = root.querySelector(VIEWER);
  if (!viewer) return all.length > 0;
  return all.some((el) => el !== viewer && (viewer.contains(el) || Boolean(viewer.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)));
};
