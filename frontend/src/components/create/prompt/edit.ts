/**
 * Replaces `from..to` of the box with `text` as the browser's own edit, so Ctrl+Z takes it back and the box fires its input event.
 * When the browser refuses the command the state is set directly and the change cannot be undone; that is logged.
 */
export function editText(box: HTMLTextAreaElement | null, from: number, to: number, text: string, onChange: (text: string) => void): void {
  if (!box) return;
  const before = box.value;
  if (from === to && text === "") return;
  const back = document.activeElement;
  box.focus();
  box.setSelectionRange(from, to);
  const done = text === "" ? document.execCommand("delete") : document.execCommand("insertText", false, text);
  if (back instanceof HTMLElement && back !== box) back.focus();
  if (done) return;
  console.warn("[prompt] the browser refused the edit command; the change cannot be undone with Ctrl+Z");
  onChange(before.slice(0, from) + text + before.slice(to));
}
