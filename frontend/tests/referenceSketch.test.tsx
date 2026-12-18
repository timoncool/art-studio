import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import SketchReference from "../src/components/create/sections/references/SketchReference";
import * as actions from "../src/components/create/sections/references/actions";
import "../src/lib/i18n";

it("draws a reference in the chosen format, reopens it, applies the PNG and undoes the last stroke", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const stroke = vi.fn();
  const context = { fillRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke };
  const blob = new Blob(["sketch"], { type: "image/png" });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return { ...context, canvas: this } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(blob));
  const add = vi.spyOn(actions, "addFiles").mockResolvedValue();
  try {
    act(() => root.render(<SketchReference size={{ width: 768, height: 512 }} disabled={false} />));
    const toggle = host.querySelector("button")!;
    act(() => toggle.click());
    const canvas = host.querySelector("canvas")!;
    expect([canvas.width, canvas.height]).toEqual([768, 512]);
    canvas.setPointerCapture = vi.fn();
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 384, 256);
    act(() => {
      canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 20 }));
      canvas.dispatchEvent(new PointerEvent("lostpointercapture", { bubbles: true, pointerId: 42 }));
      canvas.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 22, clientY: 40 }));
      canvas.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 23, clientY: 41 }));
      canvas.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 99, clientY: 98 }));
    });
    expect(stroke).toHaveBeenCalledTimes(3);
    expect(context.lineTo).toHaveBeenLastCalledWith(46, 82);
    act(() => toggle.click());
    act(() => toggle.click());
    const buttons = host.querySelectorAll("button");
    const apply = buttons[buttons.length - 1];
    await act(async () => apply.click());
    expect(add).toHaveBeenCalledExactlyOnceWith([blob]);
    act(() => buttons[buttons.length - 2].click());
    expect(apply.disabled).toBe(true);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
