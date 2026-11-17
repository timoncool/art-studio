import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";

vi.mock("../src/lib/api", () => ({ api: {} }));
vi.stubGlobal("fetch", () => new Promise(() => {}));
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

async function mount(under: "sheet" | "settings" | null = null, steps?: { upscale: () => null }) {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  host = document.createElement("div");
  document.body.append(host);
  const below = under ? createElement("aside", { id: "below", role: "dialog", "aria-modal": "true", ...(under === "sheet" ? { "data-under-viewer": "" } : {}) }) : null;
  const app = createElement(I18nextProvider, { i18n }, below, createElement(Hotkeys),createElement(Lightbox, { items, currentId: "a", onChange: () => {}, onClose: () => {}, steps }));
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

  it("shows the keys of the viewer's own commands, found by their key", async () => {
    await mount(null, { upscale: () => null });
    await ctrlK();
    const keyOf = (label: string) => option(label)?.querySelector("kbd")?.textContent;
    expect(keyOf("Compare two pictures")).toBe("C");
    expect(keyOf("Film strip")).toBe("T");
    expect(keyOf("Parameters")).toBe("I");
    expect(keyOf("Enlarge")).toBe("U");
  });

  it("lists a show-only command for every panel of the screen under 'panel' and never closes one (W9)", async () => {
    await mount();
    await ctrlK();
    const field = document.querySelector<HTMLInputElement>('[role="dialog"] input, input[aria-label]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { setter.call(field, "panel"); field.dispatchEvent(new Event("input", { bubbles: true })); });
    const labels = Array.from(document.querySelectorAll('[role="option"]')).map((li) => li.textContent ?? "");
    for (const name of ["Settings", "Film strip", "Parameters"]) expect(labels.some((text) => text.includes(`Show panel: ${name}`))).toBe(true);
    const panel = () => document.querySelector(".lx-overlay")?.classList.contains("with-panel");
    for (let round = 0; round < 2; round += 1) {
      await act(async () => option("Show panel: Parameters")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
      expect(panel()).toBe(true);
      await ctrlK();
      await act(async () => { setter.call(document.querySelector<HTMLInputElement>("input[aria-label]")!, "panel"); document.querySelector("input[aria-label]")!.dispatchEvent(new Event("input", { bubbles: true })); });
    }
    await act(async () => option("Show panel: Film strip")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(pressed("Film strip")).toBe("true");
  });

  it("lets the interface scale keys act while the palette is open, and no other key", async () => {
    const { bindKeyAction } = await import("../src/lib/keyStore");
    const scaled = vi.fn();
    const other = vi.fn();
    const unbind = [bindKeyAction("scale-up", scaled), bindKeyAction("viewer-strip", other)];
    await mount();
    await ctrlK();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "=", code: "Equal", ctrlKey: true, bubbles: true, cancelable: true })); });
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "t", code: "KeyT", bubbles: true, cancelable: true })); });
    unbind.forEach((off) => off());
    expect(scaled).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
  });

  it("runs the compare command", async () => {
    await mount();
    await ctrlK();
    await act(async () => option("Compare two pictures")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(pressed("Compare two pictures")).toBe("true");
  });

  it("runs a command over the viewer when the model sheet lies under it", async () => {
    await mount("sheet");
    expect(document.querySelector("#below")).not.toBeNull();
    const before = pressed("Film strip");
    await ctrlK();
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => option("Film strip")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(pressed("Film strip")).not.toBe(before);
  });

  it("opens over another modal window too (W9)", async () => {
    await mount("settings");
    expect(document.querySelector("#below")).not.toBeNull();
    await ctrlK();
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
  });

  it("draws the palette inside the viewer's own fullscreen and runs a command there", async () => {
    await mount();
    const overlay = document.querySelector(".lx-overlay")!;
    Object.defineProperty(document, "fullscreenElement", { value: overlay, configurable: true });
    const before = pressed("Film strip");
    await ctrlK();
    expect(overlay.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => option("Film strip")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(pressed("Film strip")).not.toBe(before);
  });
});
