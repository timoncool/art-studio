import { act, createElement, Fragment, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentProjectId, setCurrentProjectId } from "../src/components/projects/current";
import Lightbox, { type ViewerSteps } from "../src/components/viewer/Lightbox";
import type { LightboxItem } from "../src/components/viewer/lightboxLogic";
import { nextSlideId } from "../src/components/viewer/slideshow";
import type { Work } from "../src/lib/art";
import { useAllCommands } from "../src/lib/commands";
import en from "../src/locales/en.json";

const workState = vi.hoisted(() => ({ work: { recipe: {} } as Work | null }));
vi.mock("../src/components/viewer/Details", () => ({ default: () => null }));
vi.mock("../src/components/viewer/useWork", () => ({
  useWork: () => ({ work: workState.work, error: null, reload: () => undefined }),
}));

const local = ["a", "b", "c"].map((id) => ({ id, prompt: id, width: 64, height: 64 }));
const remote = { ...local[1], remote: { file: "/remote.png", thumb: "/thumb.png" } };
const slideshow = { start: "Start slideshow", pause: "Pause slideshow" };
let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  workState.work = { recipe: {} } as Work;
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

async function mount(initial = local as LightboxItem[], steps: ViewerSteps = { repeat: async () => null }, withOpener = false) {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: { ...en, viewer: { ...en.viewer, slideshow } } } } });
  vi.useFakeTimers();
  const changed = vi.fn();
  const closed = vi.fn();
  let update: (id: string, items?: LightboxItem[]) => void = () => undefined;
  let reopen: () => void = () => undefined;
  function Viewer() {
    const [items, setItems] = useState(initial);
    const [id, setId] = useState(initial[0].id);
    const [open, setOpen] = useState(!withOpener);
    update = (next, entries) => {
      if (entries) setItems(entries);
      setId(next);
    };
    reopen = () => { setId(initial[0].id); setOpen(true); };
    return createElement(Fragment, null,
      withOpener ? createElement("button", { "aria-label": "Open fixture viewer", onClick: reopen }) : null,
      open ? createElement(Lightbox, {
        items, currentId: id,
        onChange: (next) => { changed(next); setId(next); },
        onClose: () => { closed(); setOpen(false); },
        steps,
      }) : null,
    );
  }
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(Viewer))));
  return {
    changed,
    closed,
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

it("omits the control action from the local viewer and command palette, preserving the other actions", async () => {
  await mount();
  const steps = document.querySelector(".lx-steps")!;
  expect(steps.textContent).toContain(en.viewer.steps.repeat);
  expect(steps.textContent).not.toContain("As control");
  const target = document.createElement("div");
  const commands = createRoot(target);
  function ReadCommands() {
    return createElement("output", null, useAllCommands().map(({ id }) => id).join(" "));
  }
  try {
    await act(async () => commands.render(createElement(ReadCommands)));
    const ids = target.textContent?.split(" ");
    expect(ids).toContain("viewer.upscale");
    expect(ids).not.toContain("viewer.control");
  } finally {
    await act(async () => commands.unmount());
  }
});

describe("exact replay of a saved Upscale in the Library viewer", () => {
  const exact = () => named(en.create.launch.repeatExactly);
  const tagged = { id: local[0].id, recipe: { kind: "image_upscale" } } as unknown as Work;
  const status = () => document.querySelector(".lx-say[role=status]")?.textContent;

  it.each([true, false])("announces the queue result %s and guards a pending submission", async (queued) => {
    workState.work = tagged;
    let answer!: (queued: boolean) => void;
    const replayUpscale = vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    const repeat = vi.fn(async () => null);
    const { changed, closed } = await mount(local, { replayUpscale, repeat });

    const button = exact()!;
    button.focus();
    expect(document.activeElement).toBe(button);
    for (const [keyboardKey, code] of [["Enter", "Enter"], [" ", "Space"]]) {
      const event = new KeyboardEvent("keydown", { key: keyboardKey, code, bubbles: true, cancelable: true });
      button.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    await act(async () => { button.click(); button.click(); });
    expect(replayUpscale).toHaveBeenCalledExactlyOnceWith(tagged.id, tagged);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(status()).toBe(en.viewer.steps.replayUpscalePending);

    await act(async () => answer(queued));
    expect(button.getAttribute("aria-disabled")).toBe("false");
    expect(status()).toBe(queued ? en.viewer.steps.replayUpscaleQueued : en.viewer.steps.replayUpscaleFailed);
    expect(document.activeElement).toBe(button);
    expect(repeat).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
  });

  it.each([
    ["selection", true],
    ["selection", false],
    ["project", true],
    ["project", false],
  ] as const)("keeps a replay result off a changed %s when queued is %s", async (change, queued) => {
    const previousProject = currentProjectId();
    setCurrentProjectId("original-project");
    try {
      workState.work = tagged;
      let answer!: (queued: boolean) => void;
      const replayUpscale = vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve; }));
      const fixture = await mount(local, { replayUpscale });
      await click(exact());
      expect(status()).toBe(en.viewer.steps.replayUpscalePending);

      if (change === "selection") {
        workState.work = { ...tagged, id: local[1].id };
        await fixture.update(local[1].id);
      } else {
        setCurrentProjectId("next-project");
        await fixture.update(tagged.id, [...local]);
      }
      expect(status()).toBeUndefined();
      expect(exact()?.getAttribute("aria-disabled")).toBe("true");
      await click(exact());

      await act(async () => answer(queued));
      expect(status()).toBeUndefined();
      expect(exact()?.getAttribute("aria-disabled")).toBe("false");

      setCurrentProjectId("original-project");
      workState.work = tagged;
      await fixture.update(tagged.id, [...local]);
      expect(status()).toBe(queued ? en.viewer.steps.replayUpscaleQueued : en.viewer.steps.replayUpscaleFailed);
      await tick(2500);
      expect(status()).toBeUndefined();
      expect(replayUpscale).toHaveBeenCalledExactlyOnceWith(tagged.id, tagged);
    } finally {
      setCurrentProjectId(previousProject);
    }
  });

  it.each([
    ["loading", local, null, true],
    ["untagged", local, { ...tagged, recipe: { model: "legacy" } }, true],
    ["mismatched ID", local, { ...tagged, id: "other" }, true],
    ["remote", [{ ...remote, id: tagged.id }], tagged, true],
    ["without Library opt-in", local, tagged, false],
  ] as const)("hides the exact action for %s", async (_case, items, work, enabled) => {
    workState.work = work;
    const replayUpscale = vi.fn(async () => true);
    await mount([...items], { replayUpscale: enabled ? replayUpscale : undefined, repeat: async () => null });
    expect(exact()).toBeNull();
    expect(replayUpscale).not.toHaveBeenCalled();
  });
});

describe("Upscale from the viewer", () => {
  it.each(["button", "shortcut"])("closes the viewer and restores focus after a successful %s", async (entry) => {
    const upscale = vi.fn<NonNullable<ViewerSteps["upscale"]>>().mockReturnValue(null);
    const { closed } = await mount(local, { upscale }, true);
    const opener = named("Open fixture viewer")!;
    opener.focus();
    await click(opener);
    const viewer = document.querySelector<HTMLElement>('.lx-overlay[aria-modal="true"]');
    expect(document.activeElement).toBe(viewer);

    if (entry === "button") await click(named(en.create.upscale));
    else await key("u", "KeyU");
    expect(upscale).toHaveBeenCalledExactlyOnceWith(local[0]);
    expect(closed).toHaveBeenCalledOnce();
    expect(document.querySelector(".lx-overlay")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it.each([true, false])("announces a refusal and keeps the viewer open (preflight: %s)", async (preflight) => {
    const refusal = "viewer.steps.cannotUpscale";
    const upscale = vi.fn<NonNullable<ViewerSteps["upscale"]>>().mockReturnValue(refusal);
    const { closed } = await mount(local, { upscale, upscaleWhy: preflight ? () => refusal : undefined }, true);
    const opener = named("Open fixture viewer")!;
    opener.focus();
    await click(opener);
    await key("u", "KeyU");

    expect(upscale).toHaveBeenCalledTimes(preflight ? 0 : 1);
    expect(closed).not.toHaveBeenCalled();
    expect(document.querySelector('.lx-overlay [role="status"]')?.textContent).toBe(en.viewer.steps.cannotUpscale);
    await key("Escape");
    expect(closed).toHaveBeenCalledOnce();
    expect(document.querySelector(".lx-overlay")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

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
