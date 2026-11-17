import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNDO_MS, usePromptUi } from "../src/components/create/prompt/promptUi";
import { replaceWith, takeBack } from "../src/components/create/prompt/replace";

describe("replace and undo", () => {
  let box: HTMLTextAreaElement;
  beforeEach(() => {
    vi.useFakeTimers();
    box = document.createElement("textarea");
    document.body.appendChild(box);
    box.value = "old prompt";
    (document as unknown as { execCommand: unknown }).execCommand = (command: string, _ui: boolean, text?: string) => {
      box.value = command === "delete" ? "" : (text ?? "");
      return true;
    };
    usePromptUi.setState({ undo: null, editRefused: false });
  });
  afterEach(() => {
    vi.useRealTimers();
    box.remove();
  });

  it("offers the replaced text and Undo puts it back", () => {
    expect(replaceWith(box, "new prompt", { show: true, undoable: true })).toBe(true);
    expect(box.value).toBe("new prompt");
    expect(usePromptUi.getState().undo?.text).toBe("old prompt");
    takeBack(box);
    expect(box.value).toBe("old prompt");
    expect(usePromptUi.getState().undo).toBeNull();
  });

  it("offers nothing for an empty box, an equal text or a non-undoable edit", () => {
    replaceWith(box, "x", { show: false, undoable: false });
    expect(usePromptUi.getState().undo).toBeNull();
    box.value = "";
    replaceWith(box, "x", { show: true, undoable: true });
    expect(usePromptUi.getState().undo).toBeNull();
    replaceWith(box, "x", { show: true, undoable: true });
    expect(usePromptUi.getState().undo).toBeNull();
  });

  it("drops the offer after the timeout", () => {
    replaceWith(box, "new", { show: true, undoable: true });
    vi.advanceTimersByTime(UNDO_MS - 1);
    expect(usePromptUi.getState().undo).not.toBeNull();
    vi.advanceTimersByTime(2);
    expect(usePromptUi.getState().undo).toBeNull();
  });

  it("reports a refused edit and changes nothing", () => {
    (document as unknown as { execCommand: unknown }).execCommand = () => false;
    expect(replaceWith(box, "new", { show: true, undoable: true })).toBe(false);
    expect(usePromptUi.getState().editRefused).toBe(true);
    expect(usePromptUi.getState().undo).toBeNull();
  });
});
