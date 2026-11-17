import { editText } from "./edit";
import { usePromptUi } from "./promptUi";

/** Replaces the whole box as a shown edit; the text it put aside is offered back when `undoable` and there was any. */
export function replaceWith(box: HTMLTextAreaElement | null, text: string, how: { show: boolean; undoable: boolean }): boolean {
  const before = box?.value ?? "";
  const done = editText(box, 0, before.length, text, how.show);
  const ui = usePromptUi.getState();
  ui.setEditRefused(!done);
  if (done && how.undoable && before.trim() !== "" && before !== text) ui.offerUndo(before);
  return done;
}

/** Puts the text a replacement set aside back into the box and closes the offer. */
export function takeBack(box: HTMLTextAreaElement | null): void {
  const { undo, dropUndo } = usePromptUi.getState();
  if (!undo) return;
  replaceWith(box, undo.text, { show: true, undoable: false });
  dropUndo();
  box?.focus();
}
