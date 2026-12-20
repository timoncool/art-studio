import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import ExtendFrame from "../src/components/create/ExtendFrame";
import { useCreate } from "../src/components/create/createStore";
import type { ModelCard } from "../src/lib/art";

vi.mock("react-i18next", async (original) => ({
  ...await original<typeof import("react-i18next")>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("extension handles", () => {
  it("rolls back interrupted drags, but keeps a pointerup and lets Home shrink the margin again", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const previous = useCreate.getState();
    const host = document.createElement("div");
    const root = createRoot(host);
    const sides = { left: 0, right: 0, top: 0, bottom: 0 };
    const model = { id: "test", size: { multiple: 16, max_side: 2048, max_pixels: 1536 * 1024, min_side: 256 } } as ModelCard;
    try {
      useCreate.setState({ sides, mode: "extend", models: [model], modelId: model.id });
      act(() => root.render(<ExtendFrame source={{ width: 1024, height: 1024 }} src="test.png" />));
      const handle = host.querySelector<HTMLButtonElement>(".cr-handle.right")!;
      Object.assign(handle, { setPointerCapture: vi.fn(), hasPointerCapture: () => false });
      host.querySelector(".cr-xarea")!.getBoundingClientRect = () => new DOMRect(0, 0, 320, 320);
      host.querySelector(".cr-xframe")!.getBoundingClientRect = () => new DOMRect(32, 32, 256, 256);
      const pointer = (type: string, clientX: number) => act(() => {
        handle.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 0, bubbles: true, clientX, clientY: 160 }));
      });
      const drag = () => {
        pointer("pointerdown", 288);
        pointer("pointermove", 304);
        expect(useCreate.getState().sides.right).toBe(64);
        expect(host.querySelector(".cr-context-range")).not.toBeNull();
      };
      for (const type of ["pointercancel", "lostpointercapture", "Escape", "blur"]) {
        drag();
        if (type === "Escape") act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: type })); });
        else if (type === "blur") act(() => { window.dispatchEvent(new Event(type)); });
        else pointer(type, 304);
        expect(useCreate.getState().sides).toEqual(sides);
        expect(host.querySelector(".cr-xframe.dragging")).toBeNull();
      }
      drag();
      pointer("pointerup", 304);
      pointer("lostpointercapture", 304);
      expect(useCreate.getState().sides.right).toBe(64);
      act(() => { handle.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })); });
      expect(useCreate.getState().sides).toEqual(sides);
    } finally {
      act(() => root.unmount());
      useCreate.setState(previous, true);
      vi.unstubAllGlobals();
    }
  });
});
