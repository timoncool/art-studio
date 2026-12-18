import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import PanelResize from "../src/components/create/PanelResize";
import { UI_SCALE_EVENT } from "../src/lib/uiScale";
import { expect, it, vi } from "vitest";
import { snapPanel } from "../src/lib/useFloatable";

it("aligns with window edges and adjacent panels, leaving free positions alone", () => {
  expect(snapPanel(9, 495, 300, 300, 1200, 800)).toEqual({ x:4, y:496 });
  const peer = {left:600, right:900, top:40, bottom:420};
  expect(snapPanel(308, 43, 300, 300, 1200, 800, peer)).toEqual({ x:300, y:40 });
  expect(snapPanel(590, 412, 300, 300, 1200, 800, peer)).toEqual({ x:600, y:420 });
  expect(snapPanel(176, 132, 300, 300, 1200, 800, peer)).toEqual({ x:176, y:132 });
});

it.each([true, false])("restores independent docked and floating widths and respects the opposite panel (gallery: %s)", left => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const prefix = "art:panel:" + (left ? "gallery" : "settings");
  const dock = prefix + ":dock";
  const float = prefix + ":float";
  localStorage.setItem(dock, "350");
  localStorage.setItem(float, "400");
  localStorage.setItem(float + ":h", "320");
  const host = document.body.appendChild(document.createElement("div"));
  const peer = host.appendChild(document.createElement("aside"));
  peer.className = left ? "cr-panel" : "cr-strip";
  peer.setAttribute("aria-hidden", "false");
  const panel = host.appendChild(document.createElement("aside"));
  const root = createRoot(panel);
  const render = (floating: boolean) => act(() => root.render(createElement(PanelResize, { left, floating, label: "Panel" })));
  const width = () => parseFloat(panel.style.getPropertyValue("--panel-w"));
  const prior = document.documentElement.style.zoom;
  vi.spyOn(window, "innerWidth", "get").mockReturnValue(1200);
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(900);
  vi.spyOn(host, "clientWidth", "get").mockReturnValue(1120);
  vi.spyOn(peer, "offsetWidth", "get").mockReturnValue(300);
  vi.spyOn(panel, "offsetWidth", "get").mockImplementation(width);
  vi.spyOn(panel, "offsetHeight", "get").mockImplementation(() => parseFloat(panel.style.getPropertyValue("--panel-h")) || 200);
  try {
    render(false);
    const key = (key: string) => act(() => {
      panel.querySelector(".cr-width")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
    expect(width()).toBe(350);
    key(left ? "ArrowRight" : "ArrowLeft");
    expect(localStorage.getItem(dock)).toBe("366");
    key("Home");
    expect(width()).toBe(left ? 190 : 284);
    key("End");
    expect(width()).toBe(1120 - 300 - 310);
    render(true);
    expect(width()).toBe(400);
    expect(panel.style.getPropertyValue("--panel-h")).toBe("320px");
    const bottom = panel.querySelector('[role="separator"][aria-orientation="horizontal"]')!;
    act(() => { bottom.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
    expect(bottom.getAttribute("aria-valuenow")).toBe("336");
    expect(localStorage.getItem(float + ":h")).toBe("336");
    expect(localStorage.getItem(float)).toBe("400");
    document.documentElement.style.zoom = "2";
    localStorage.setItem(float, "720");
    act(() => { window.dispatchEvent(new Event(UI_SCALE_EVENT)); });
    expect(width()).toBe(596);
    document.documentElement.style.zoom = prior;
    render(false);
    expect(width()).toBe(510);
    expect(panel.style.getPropertyValue("--panel-h")).toBe("");
    localStorage.removeItem(float);
    localStorage.removeItem(float + ":h");
    vi.spyOn(panel, "offsetWidth", "get").mockReturnValue(320);
    render(true);
    const grip = panel.querySelector(".cr-width")!;
    expect(grip.getAttribute("aria-valuenow")).toBe("320");
    expect(grip.getAttribute("aria-valuemax")).toBe("1196");
    expect(panel.querySelector(".cr-height")?.getAttribute("aria-valuemax")).toBe("896");
    expect(panel.style.getPropertyValue("--panel-w")).toBe("");
    const parentKey = vi.fn();
    host.addEventListener("keydown", parentKey);
    key("ArrowRight");
    expect(parentKey).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
    document.documentElement.style.zoom = prior;
    for (const key of [dock, float, float + ":h"]) localStorage.removeItem(key);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
