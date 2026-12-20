import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Lightbox from "../src/components/viewer/Lightbox";
import en from "../src/locales/en.json";

vi.mock("../src/components/viewer/useWork", () => ({
  useWork: () => ({ work: null, error: null, reload: () => undefined }),
}));

const items = ["a", "b", "c"].map((id) => ({ id, prompt: id, width: 64, height: 64 }));
let host: HTMLDivElement;
let root: Root;
let fullscreenElement: HTMLElement | null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  fullscreenElement = null;
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fullscreenElement });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Reflect.deleteProperty(document, "fullscreenElement");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const viewer = () => document.querySelector<HTMLElement>(".lx-overlay")!;
const panel = () => document.querySelector<HTMLElement>(".lx-panel");
const heading = () => panel()!.querySelector("h2")!;
const toggle = () => viewer().querySelector<HTMLButtonElement>(`button[aria-label="${en.viewer.parameters}"]`)!;
const dockedLeft = () => viewer().classList.contains("lx-dock-left");
const click = (button: HTMLElement) => act(async () => button.click());
const pointer = (target: HTMLElement, type: string, x: number) => act(async () => {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, clientX: x }));
});
const key = (target: HTMLElement, key: string) => act(async () => {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }));
});

async function mount() {
  const query = Object.assign(new EventTarget(), { matches: false });
  vi.spyOn(window, "matchMedia").mockReturnValue(query as MediaQueryList);
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const onChange = vi.fn();
  const onClose = vi.fn();
  const render = (currentId = "b", entries = items) => act(async () => {
    root.render(createElement(I18nextProvider, { i18n }, createElement(Lightbox, {
      items: entries, currentId, onChange, onClose,
    })));
  });
  await render();
  vi.spyOn(viewer(), "getBoundingClientRect").mockReturnValue(new DOMRect(100, 0, 1200, 800));
  return {
    render, onChange, onClose,
    resize: (matches: boolean) => act(async () => {
      query.matches = matches;
      query.dispatchEvent(new Event("change"));
    }),
  };
}

describe("viewer details docking", () => {
  it("docks by header drag and preserves side and current details through refresh and collapse", async () => {
    const { render, onChange } = await mount();
    expect(dockedLeft()).toBe(false);
    const handle = heading();
    expect(handle.textContent).toBe(en.viewer.parameters);
    expect(handle.tabIndex).toBe(0);
    const capture = vi.fn();
    Object.defineProperty(handle, "setPointerCapture", { value: capture });
    await pointer(handle, "pointerdown", 1160);
    await pointer(handle, "pointerup", 500);
    expect(capture).toHaveBeenCalledWith(1);
    expect(dockedLeft()).toBe(true);

    await render("b", [items[2], items[0], { ...items[1], prompt: "updated b" }]);
    handle.focus();
    expect(dockedLeft()).toBe(true);
    await click(toggle());
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(toggle());
    await click(toggle());
    expect(dockedLeft()).toBe(true);
    expect(viewer().getAttribute("aria-label")).toBe("updated b");
    expect(panel()?.querySelector(".lx-prompt")?.textContent).toBe("updated b");
    expect(viewer().querySelector('.lx-film[aria-current="true"]')).toBe(viewer().querySelectorAll(".lx-film")[2]);

    await render("c");
    expect(dockedLeft()).toBe(true);
    expect(panel()?.querySelector(".lx-prompt")?.textContent).toBe("c");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("uses focused arrows to dock in fullscreen but leaves gallery arrows available elsewhere", async () => {
    const { onChange } = await mount();
    const fullscreen = viewer().querySelector<HTMLButtonElement>(`button[aria-label="${en.viewer.fullscreen}"]`)!;
    fullscreenElement = viewer();
    await act(async () => document.dispatchEvent(new Event("fullscreenchange")));
    expect(fullscreen.getAttribute("aria-pressed")).toBe("true");
    const handle = heading();
    handle.focus();
    await key(handle, "ArrowLeft");
    expect(dockedLeft()).toBe(true);
    await key(handle, "ArrowRight");
    expect(dockedLeft()).toBe(false);
    expect(document.activeElement).toBe(handle);
    expect(onChange).not.toHaveBeenCalled();

    fullscreenElement = null;
    await act(async () => document.dispatchEvent(new Event("fullscreenchange")));
    viewer().focus();
    await key(viewer(), "ArrowRight");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("c");
  });

  it("ignores clicks, cancelled drags and narrow overlay drags", async () => {
    const { resize, onChange } = await mount();
    const handle = heading();
    Object.defineProperty(handle, "setPointerCapture", { value: vi.fn() });
    await pointer(handle, "pointerdown", 702);
    await pointer(handle, "pointerup", 699);
    await click(handle);
    expect(dockedLeft()).toBe(false);
    await pointer(handle, "pointerdown", 1160);
    await pointer(handle, "pointercancel", 500);
    await pointer(handle, "pointerup", 500);
    expect(dockedLeft()).toBe(false);

    handle.focus();
    await key(handle, "ArrowLeft");
    await resize(true);
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(toggle());
    await click(toggle());
    expect(heading().tabIndex).toBe(-1);
    expect(heading().hasAttribute("aria-keyshortcuts")).toBe(false);
    await pointer(heading(), "pointerdown", 1050);
    await pointer(heading(), "pointerup", 400);
    expect(dockedLeft()).toBe(false);
    expect(panel()).not.toBeNull();
    await resize(false);
    expect(dockedLeft()).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("viewer comparison Escape", () => {
  it("returns focus from a comparison child to the surviving Compare toggle", async () => {
    const { onClose } = await mount();
    const compare = viewer().querySelector<HTMLButtonElement>(`button[aria-label="${en.viewer.compare.toggle}"]`)!;
    await click(compare);
    const picker = viewer().querySelector<HTMLButtonElement>(".lx-pair-trigger")!;
    picker.focus();
    expect(document.activeElement).toBe(picker);

    await key(picker, "Escape");

    expect(viewer().querySelector(".lx-cmp")).toBeNull();
    expect(compare.getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(compare);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps focus on a surviving control outside comparison", async () => {
    const { onClose } = await mount();
    const compare = viewer().querySelector<HTMLButtonElement>(`button[aria-label="${en.viewer.compare.toggle}"]`)!;
    await click(compare);
    const parameters = toggle();
    parameters.focus();

    await key(parameters, "Escape");

    expect(viewer().querySelector(".lx-cmp")).toBeNull();
    expect(document.activeElement).toBe(parameters);
    expect(onClose).not.toHaveBeenCalled();
  });
});
