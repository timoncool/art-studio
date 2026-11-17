let lit = false;

/** True while a replacement made through `editText` with `show` set is being delivered to the box's change handler. */
export const isShownEdit = (): boolean => lit;

/**
 * Replaces `from..to` of the box with `text` as the browser's own edit, so Ctrl+Z takes it back and the box fires its input event.
 * Returns false when the browser refused the command; nothing was changed then. `show` asks the field to flash for the change.
 */
export function editText(box: HTMLTextAreaElement | null, from: number, to: number, text: string, show = false): boolean {
  if (!box) return false;
  if (from === to && text === "") return true;
  const back = document.activeElement;
  box.focus();
  box.setSelectionRange(from, to);
  lit = show;
  try {
    const done = text === "" ? document.execCommand("delete") : document.execCommand("insertText", false, text);
    if (back instanceof HTMLElement && back !== box) back.focus();
    return done;
  } finally {
    lit = false;
  }
}
