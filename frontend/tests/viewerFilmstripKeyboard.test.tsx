import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Lightbox from "../src/components/viewer/Lightbox";
import { itemOfWork } from "../src/components/viewer/lightboxLogic";
import { BASE } from "../src/lib/api";
import type { Work, WorkSummary } from "../src/lib/art";
import en from "../src/locales/en.json";

vi.mock("../src/components/canvas/canvasStore", () => ({ useCanvasAvailability: () => false }));

const tiles = ["first", "second", "third"].map((id, index): WorkSummary => ({
  id, prompt: id, width: 64, height: 48, created_at: index + 1, operation: "generate",
  model: "fixture", seed: index, task: index < 2 ? "pair" : null, parent: null,
  favorite: false, disliked: false,
}));

let reports: Record<string, Pick<Work, "detector" | "detectors">> = {};
const request = vi.fn(async (url: string, options: RequestInit) => {
  const tile = tiles.find(({ id }) => url === `${BASE}/works/${id}`);
  if (!tile || (options.method && options.method !== "GET")) throw new Error(`Unexpected request: ${url}`);
  const work: Work = {
    ...tile, ...reports[tile.id], file: `${tile.id}.png`, recipe: { model: tile.model }, parent: undefined,
    task: tile.task ?? undefined, project: tile.project ?? undefined,
    origin: { engine: "fixture", engine_version: "1", model: tile.model, family: "fixture", place: "local", seed: tile.seed, settings: {} },
    timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
  };
  return new Response(JSON.stringify(work));
});

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  reports = {};
  request.mockClear();
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const viewer = () => document.querySelector<HTMLDivElement>(".lx-overlay");
const film = () => [...document.querySelectorAll<HTMLButtonElement>(".lx-film")];
const button = (label: string) => viewer()!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const click = (target: HTMLButtonElement) => act(async () => { target.focus(); target.click(); });
const key = async (key: string, code = key) => {
  const event = new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true });
  await act(async () => { document.activeElement!.dispatchEvent(event); });
  return event.defaultPrevented;
};

function expectFrame(id: string, position: number, count: number) {
  expect(viewer()?.getAttribute("aria-label")).toBe(id);
  expect(film()).toHaveLength(count);
  const current = film().filter((tile) => tile.hasAttribute("aria-current"));
  expect(current).toEqual([film()[position - 1]]);
  expect(current[0].getAttribute("aria-current")).toBe("true");
  expect(current[0].getAttribute("aria-label")).toBe(`Picture ${position} of ${count}`);
  expect(current[0].classList.contains("on")).toBe(true);
}

async function mount() {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const selected = vi.fn();
  const closed = vi.fn();
  let refresh!: (items: WorkSummary[], selectedByOwner?: string) => void;

  function Fixture() {
    const [items, setItems] = useState(tiles);
    const [id, setId] = useState(tiles[0].id);
    const [open, setOpen] = useState(false);
    refresh = (entries, selectedByOwner) => {
      setItems(entries);
      if (selectedByOwner !== undefined) setId(selectedByOwner);
    };
    return <>
      <button type="button" onClick={() => setOpen(true)}>Open tile</button>
      {open && <Lightbox items={items.map(itemOfWork)} currentId={id}
        onChange={(next) => { selected(next); setId(next); }} onClose={() => { closed(); setOpen(false); }}
        feedback={<input aria-label="Fixture text" />} />}
    </>;
  }

  await act(async () => root.render(<I18nextProvider i18n={i18n}><Fixture /></I18nextProvider>));
  const opener = host.querySelector("button")!;
  await click(opener);
  expect(document.activeElement).toBe(viewer());
  return { opener, selected, closed, refresh: (items: WorkSummary[], selectedByOwner?: string) => act(async () => refresh(items, selectedByOwner)) };
}

describe("detector overlays", () => {
  const box = { label: "face", score: 0.92, x: 16, y: 12, w: 32, h: 24 };
  const space = { width: 64, height: 48 };
  const report = { boxes: [box, { ...box, w: 0 }], box_space: space };

  it("shows only valid boxes on demand and opens the same picture with boxes hidden", async () => {
    reports.first = { detector: report };
    vi.stubGlobal("ResizeObserver", class {
      private callback: () => void;
      constructor(callback: () => void) { this.callback = callback; }
      observe(node: HTMLElement) {
        if (!node.classList.contains("lx-area")) return;
        Object.defineProperties(node, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
        this.callback();
      }
      disconnect() {}
    });
    const { opener } = await mount();
    const overlay = () => viewer()!.querySelector(".lx-boxes");
    const show = button(en.viewer.showBoxes);
    expect(show.title).toBe(en.viewer.showBoxes);
    expect(show.getAttribute("aria-pressed")).toBe("false");
    expect(overlay()).toBeNull();
    await click(show);
    expect(button(en.viewer.hideBoxes)).toBe(show);
    expect(show.title).toBe(en.viewer.hideBoxes);
    expect(show.getAttribute("aria-pressed")).toBe("true");
    expect(overlay()?.querySelectorAll(".lx-box")).toHaveLength(1);
    expect(overlay()?.textContent).toBe("face");
    expect(overlay()?.querySelector<HTMLElement>(".lx-box")?.style.left).toBe("25%");
    await click(show);
    expect(overlay()).toBeNull();
    await click(show);
    await click(button(en.a11y.close));
    expect(viewer()).toBeNull();
    await click(opener);
    expect(button(en.viewer.showBoxes).getAttribute("aria-pressed")).toBe("false");
    expect(overlay()).toBeNull();
  });

  it("does not offer a toggle without usable coordinates", async () => {
    reports.second = { detector: { boxes: [box], box_space: { width: 0, height: 48 } } };
    reports.third = { detector: { boxes: [{ ...box, h: 0 }, { ...box, x: 64 }], box_space: space } };
    await mount();
    for (const tile of film()) {
      await click(tile);
      expect(button(en.viewer.showBoxes)).toBeNull();
      expect(button(en.viewer.hideBoxes)).toBeNull();
    }
  });

  it("uses the current frame's reports and never shows a toggle in Compare", async () => {
    reports.first = { detectors: { library: report } };
    reports.third = { detector: report };
    await mount();
    await click(button(en.viewer.showBoxes));
    await click(film()[1]);
    expect(button(en.viewer.hideBoxes)).toBeNull();
    expect(button(en.viewer.showBoxes)).toBeNull();
    await click(film()[2]);
    expect(button(en.viewer.showBoxes).getAttribute("aria-pressed")).toBe("false");
    await click(button(en.viewer.showBoxes));
    await click(button(en.viewer.compare.toggle));
    expect(button(en.viewer.hideBoxes)).toBeNull();
    expect(button(en.viewer.showBoxes)).toBeNull();
  });
});

describe("the viewer film strip", () => {
  it("toggles with T, navigates with both arrows and returns focus on Escape", async () => {
    const { opener, selected, closed } = await mount();
    expectFrame("first", 1, 3);
    expect(film()[2].classList.contains("apart")).toBe(true);
    film()[0].focus();
    await key("ArrowRight");
    expectFrame("second", 2, 3);

    film()[1].focus();
    const toggle = button(en.viewer.strip.toggle);
    const requestsBeforeToggle = request.mock.calls.length;
    expect(request.mock.calls.map(([url]) => url)).toEqual([`${BASE}/works/first`, `${BASE}/works/second`]);
    await key("t", "KeyT");
    expect(film()).toHaveLength(0);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(toggle);
    await key("t", "KeyT");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expectFrame("second", 2, 3);
    expect(request).toHaveBeenCalledTimes(requestsBeforeToggle);
    expect(selected.mock.calls).toEqual([["second"]]);

    await key("ArrowLeft");
    expectFrame("first", 1, 3);
    expect(selected.mock.calls).toEqual([["second"], ["first"]]);
    await key("Escape");
    expect(closed).toHaveBeenCalledOnce();
    expect(viewer()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("leaves the arrows to text fields and to another modal's controls", async () => {
    const { selected } = await mount();
    viewer()!.querySelector("input")!.focus();
    expect(await key("ArrowRight")).toBe(false);
    expect(selected).not.toHaveBeenCalled();

    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    const control = modal.appendChild(document.createElement("button"));
    host.append(modal);
    control.focus();
    expect(await key("ArrowRight")).toBe(false);
    expect(await key("ArrowLeft")).toBe(false);
    expectFrame("first", 1, 3);
    expect(selected).not.toHaveBeenCalled();
  });

  it("keeps the comparison pair and leaves its divider arrows in Compare", async () => {
    const { selected } = await mount();
    await click(button(en.viewer.compare.toggle));
    const picker = viewer()!.querySelector<HTMLButtonElement>(".lx-pair-trigger")!;
    const divider = viewer()!.querySelector<HTMLElement>('[role="slider"]')!;
    expect(picker.value).toBe("second");
    divider.focus();
    await key("ArrowRight");
    expect(divider.getAttribute("aria-valuenow")).toBe("55");
    await key("t", "KeyT");
    expect(film()).toHaveLength(0);
    await key("t", "KeyT");
    expectFrame("first", 1, 3);
    expect(picker.isConnected).toBe(true);
    expect(picker.value).toBe("second");
    expect(divider.getAttribute("aria-valuenow")).toBe("55");
    expect(selected).not.toHaveBeenCalled();
  });

  it("picks B from thumbnails or the strip without replacing A; Escape closes only the picker", async () => {
    const { selected } = await mount();
    await click(button(en.viewer.compare.toggle));
    const trigger = viewer()!.querySelector<HTMLButtonElement>(".lx-pair-trigger")!;
    await click(trigger);
    const entries = [...viewer()!.querySelectorAll<HTMLButtonElement>(".lx-pair-grid button")];
    expect(entries.map(one => one.value)).toEqual(["second", "third"]);
    expect(document.activeElement).toBe(entries[0]);
    await key("ArrowRight");
    expect(document.activeElement).toBe(entries[1]);
    await key("Escape");
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await click(trigger);
    await click(viewer()!.querySelector<HTMLButtonElement>('.lx-pair-grid button[value="third"]')!);
    expect(trigger.value).toBe("third");
    expect(film()[2].dataset.pair).toBe("B");
    await click(button(en.viewer.compare.pickB));
    expect(film()[0].disabled).toBe(true);
    await click(film()[1]);
    expect(trigger.value).toBe("second");
    expect(document.activeElement).toBe(film()[1]);
    expect(await key("ArrowRight")).toBe(true);
    expect(trigger.value).toBe("third");
    expect(document.activeElement).toBe(film()[2]);
    expect(selected).not.toHaveBeenCalled();
    expectFrame("first", 1, 3);
    await click(button(en.viewer.compare.pickA));
    await click(film()[1]);
    expect(selected).toHaveBeenCalledWith("second");
  });

  it("uses only supplied remote previews and preserves blur on the trigger and tiles", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: en } } });
    const items = tiles.map((tile, index) => ({
      ...itemOfWork(tile), detectorLevel: index === 1 ? 2 : 0,
      remote: { thumb: "/preview/" + tile.id, file: "/image/" + tile.id },
    }));
    await act(async () => root.render(<I18nextProvider i18n={i18n}>
      <Lightbox currentId="first" items={items} startCompare blurMature onChange={vi.fn()} onClose={vi.fn()} />
    </I18nextProvider>));
    const trigger = viewer()!.querySelector<HTMLButtonElement>(".lx-pair-trigger")!;
    expect(trigger.querySelector("img")?.getAttribute("src")).toBe("/preview/second");
    expect(trigger.querySelector("img")?.dataset.blurred).toBe("true");
    await click(trigger);
    const entries = [...viewer()!.querySelectorAll<HTMLImageElement>(".lx-pair-grid img")];
    expect(entries.map(image => image.getAttribute("src"))).toEqual(["/preview/second", "/preview/third"]);
    expect(entries.map(image => image.dataset.blurred)).toEqual(["true", undefined]);
    expect(viewer()!.querySelector(".lx-archive-trigger")).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it("tracks the active ID across replaced tiles and respects the owner's removal fallback", async () => {
    const { opener, selected, closed, refresh } = await mount();
    await key("ArrowRight");
    const reads = request.mock.calls.length;
    await refresh([tiles[1], tiles[0], tiles[2]].map((tile) => ({ ...tile })));
    expectFrame("second", 1, 3);
    expect(request).toHaveBeenCalledTimes(reads);

    await refresh([{ ...tiles[2] }, { ...tiles[0] }], "third");
    expectFrame("third", 1, 2);
    expect(selected.mock.calls).toEqual([["second"]]);
    expect(closed).not.toHaveBeenCalled();

    await refresh([{ ...tiles[0] }]);
    expect(closed).toHaveBeenCalledOnce();
    expect(viewer()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
