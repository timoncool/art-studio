import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Lightbox from "../src/components/viewer/Lightbox";
import type { LightboxItem } from "../src/components/viewer/lightboxLogic";
import { nextSlideId } from "../src/components/viewer/slideshow";
import en from "../src/locales/en.json";

vi.mock("../src/components/viewer/Details", () => ({ default: () => null }));
vi.mock("../src/components/viewer/useWork", () => ({
  useWork: () => ({ work: { recipe: {} }, error: null, reload: () => undefined }),
}));

const local = ["a", "b", "c"].map((id) => ({ id, prompt: id, width: 64, height: 64 }));
const remote = { ...local[1], remote: { file: "/remote.png", thumb: "/thumb.png" } };
const slideshow = { start: "Start slideshow", pause: "Pause slideshow" };
let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", () => new Promise(() => {}));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(initial = local as LightboxItem[]) {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: { ...en, viewer: { ...en.viewer, slideshow } } } } });
  vi.useFakeTimers();
  const changed = vi.fn();
  let update: (id: string, items?: LightboxItem[]) => void = () => undefined;
  let reopen: () => void = () => undefined;
  function Viewer() {
    const [items, setItems] = useState(initial);
    const [id, setId] = useState(initial[0].id);
    const [open, setOpen] = useState(true);
    update = (next, entries) => {
      if (entries) setItems(entries);
      setId(next);
    };
    reopen = () => { setId(initial[0].id); setOpen(true); };
    return open ? createElement(Lightbox, {
      items, currentId: id,
      onChange: (next) => { changed(next); setId(next); },
      onClose: () => setOpen(false),
      steps: { repeat: async () => null },
    }) : null;
  }
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(Viewer))));
  return {
    changed,
    update: (id: string, items?: LightboxItem[]) => act(async () => update(id, items)),
    reopen: () => act(async () => reopen()),
  };
}

const control = () => document.querySelector<HTMLButtonElement>(".lx-slideshow");
const named = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const click = (target: HTMLButtonElement | null = control()) => act(async () => { target!.click(); });
const tick = (milliseconds: number) => act(async () => vi.advanceTimersByTimeAsync(milliseconds));
const key = (key: string, code = key) => act(async () => window.dispatchEvent(new KeyboardEvent("keydown", {
  key, code, bubbles: true, cancelable: true,
})));

describe("viewer slideshow", () => {
  it("finds the next current entry only and never wraps", () => {
    expect(nextSlideId(local, "a")).toBe("b");
    expect(nextSlideId([local[0], local[2]], "a")).toBe("c");
    expect(nextSlideId(local, "c")).toBeNull();
    expect(nextSlideId(local, "missing")).toBeNull();
  });

  it("advances once every four seconds and finishes at the last frame with focus on the control", async () => {
    const { changed } = await mount();
    const trigger = control()!;
    expect(trigger.tabIndex).toBe(0);
    trigger.focus();
    await click();
    expect(trigger.getAttribute("aria-label")).toBe(slideshow.pause);
    await tick(3999);
    expect(changed).not.toHaveBeenCalled();
    await tick(1);
    expect(changed.mock.calls).toEqual([["b"]]);
    await tick(4000);
    expect(changed.mock.calls).toEqual([["b"], ["c"]]);
    await tick(8000);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(trigger.getAttribute("aria-label")).toBe(slideshow.start);
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(trigger);
  });

  it("offers pause and resumes with a fresh interval before manual arrows cancel playback", async () => {
    const { changed } = await mount();
    await click();
    await tick(3000);
    await click();
    await tick(4000);
    expect(changed).not.toHaveBeenCalled();
    await click();
    await tick(3999);
    expect(changed).not.toHaveBeenCalled();
    await key("ArrowRight");
    await tick(8000);
    expect(changed.mock.calls).toEqual([["b"]]);
    expect(control()?.getAttribute("aria-label")).toBe(slideshow.start);
  });

  it("recomputes the next frame after the list changes and pauses after current work is removed", async () => {
    const { changed, update } = await mount();
    await click();
    await update("a", [local[0], local[2]]);
    await tick(4000);
    expect(changed.mock.calls).toEqual([["c"]]);
    await update("a", local);
    await click();
    await tick(3999);
    await update("b", local.slice(1));
    await tick(8000);
    expect(changed.mock.calls).toEqual([["c"]]);
    expect(control()?.getAttribute("aria-label")).toBe(slideshow.start);
  });

  it("pauses for Compare, the viewer menu and hidden documents without auto-resuming", async () => {
    let hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const { changed } = await mount();
    control()?.focus();
    await click();
    await key("c", "KeyC");
    expect(control()).toBeNull();
    expect(document.activeElement).toBe(named(en.viewer.compare.toggle));
    await tick(4000);
    await key("Escape");
    expect(control()?.getAttribute("aria-label")).toBe(slideshow.start);
    await click();
    await click(named(en.viewer.steps.repeat));
    await tick(4000);
    expect(control()?.getAttribute("aria-label")).toBe(slideshow.start);
    await click(named(en.viewer.steps.repeat));
    await click();
    hidden = true;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await tick(4000);
    hidden = false;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await tick(4000);
    expect(changed).not.toHaveBeenCalled();
    expect(control()?.getAttribute("aria-label")).toBe(slideshow.start);
  });

  it("clears the timer on Escape and opens again paused", async () => {
    const { changed, reopen } = await mount();
    await click();
    await key("Escape");
    expect(control()).toBeNull();
    await tick(4000);
    await reopen();
    await tick(4000);
    expect(changed).not.toHaveBeenCalled();
    expect(control()?.getAttribute("aria-label")).toBe(slideshow.start);
  });

  it("requires two local frames and skips remote ones when available", async () => {
    const { changed, update } = await mount([local[0], remote]);
    expect(control()).toBeNull();
    await update("a", [local[0], remote, local[2]]);
    await click();
    await tick(4000);
    expect(changed.mock.calls).toEqual([["c"]]);
    await update("b");
    expect(control()).toBeNull();
  });
});
