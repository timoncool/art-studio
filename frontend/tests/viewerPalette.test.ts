import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";

vi.mock("../src/lib/api", () => ({ api: {} }));
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

const { default: Lightbox } = await import("../src/components/viewer/Lightbox");
const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const items = ["a", "b"].map((id) => ({ id, prompt: id, width: 64, height: 64, remote: { file: `http://x.test/${id}.png`, thumb: `http://x.test/${id}-t.png` } }));

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  Object.defineProperty(document, "fullscreenElement", { value: null, configurable: true });
});

async function mount(under = false) {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  host = document.createElement("div");
  document.body.append(host);
  if (under) host.innerHTML = '<aside role="dialog" aria-modal="true"></aside>';
  const app = createElement(I18nextProvider, { i18n }, createElement(Hotkeys), createElement(Lightbox, { items, currentId: "a", onChange: () => {}, onClose: () => {} }));
  root = createRoot(host);
  await act(async () => root!.render(app));
}

const ctrlK = () => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true })); });
const pressed = (label: string) => document.querySelector(`.lx-overlay [aria-label="${label}"]`)?.getAttribute("aria-pressed");
const option = (label: string) => Array.from(document.querySelectorAll('[role="option"]')).find((li) => li.textContent?.includes(label));

describe("a viewer command from the palette", () => {
  it("shows the palette over the viewer and runs the film strip command", async () => {
    await mount();
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    const before = pressed("Film strip");
    await ctrlK();
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => option("Film strip")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(pressed("Film strip")).not.toBe(before);
  });

  it("runs the compare command", async () => {
    await mount();
    await ctrlK();
    await act(async () => option("Compare two pictures")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(pressed("Compare two pictures")).toBe("true");
  });

  it("opens over the viewer when a modal sheet lies under it", async () => {
    await mount(true);
    await ctrlK();
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
  });

  it("draws the palette inside the viewer's own fullscreen", async () => {
    await mount();
    const overlay = document.querySelector(".lx-overlay")!;
    Object.defineProperty(document, "fullscreenElement", { value: overlay, configurable: true });
    await ctrlK();
    expect(overlay.querySelector('[role="listbox"]')).not.toBeNull();
  });
});
