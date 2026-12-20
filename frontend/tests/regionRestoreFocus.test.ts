import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import i18n from "../src/lib/i18n";
import ResultStrip from "../src/components/canvas/region/ResultStrip";

it("keeps Restore mask focused but prevents another activation while decoding", async () => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const restoreMask = vi.fn();
  const show = (busy: boolean) => act(async () => root.render(createElement(ResultStrip, {
    busy, restoreMask, previewing: false, togglePreview: vi.fn(), count: 0, index: 0, item: null,
    navigate: vi.fn(), preparing: false, waiting: false, stopping: false, progress: null,
    cancelled: false, error: null, stop: vi.fn(), move: null, accept: null, discard: null,
    undoDiscard: null, undoAccept: null, toLibrary: null, retry: null, retryLast: null,
  })));
  try {
    await show(false);
    const button = node.querySelector("button")!;
    expect(button.textContent).toBe(i18n.t("canvasRegion.restoreMask"));
    button.focus();
    button.click();
    await show(true);
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button);
    button.click();
    expect(restoreMask).toHaveBeenCalledTimes(1);
    await show(false);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("false");
    button.click();
    expect(restoreMask).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    node.remove();
  }
});
