import { act, createElement, Fragment, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_SELECTION, WORK_DRAG, pruned, type Selection } from "../src/components/create/feedLogic";
import { SearchField } from "../src/components/create/search/SearchBar";
import { createWorksSearch } from "../src/components/create/search/searchStore";
import LibraryGrid from "../src/components/library/LibraryGrid";
import { art, type WorkSummary } from "../src/lib/art";
import { useEscapeLayer } from "../src/lib/escape";

const works: WorkSummary[] = ["a", 'b["work"]', "c", "d", "e"].map((id, index) => ({
  id, prompt: `Prompt ${index + 1}`, width: 1200, height: 800, seed: 1, model: "test", operation: "create",
  created_at: 1, parent: null, task: null, favorite: false, disliked: false,
}));
let host: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  document.documentElement.style.removeProperty("zoom");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(initial: Selection = NO_SELECTION, { words = "", queueOpen = false, size = 192, blurMature = false } = {}) {
  const onOpen = vi.fn();
  const onSelection = vi.fn();
  const onFirstUp = vi.fn();
  const onBatchKey = vi.fn();
  const store = createWorksSearch({ alwaysOpen: false });
  store.getState().setWords(words);
  function Fixture({ items }: { items: WorkSummary[] }) {
    const gridRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const [selection, setSelection] = useState(initial);
    const visibleSelection = pruned(selection, items.map(({ id }) => id));
    const [queue, setQueue] = useState(queueOpen);
    useEscapeLayer(() => setQueue(false), queue, false);
    useLayoutEffect(() => {
      if (items.length === 0) searchRef.current?.focus();
    }, [items.length]);
    return createElement(Fragment, null,
      createElement("div", {
        className: "lb-screen",
        onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
          const cell = event.target instanceof Element ? event.target.closest(".lb-cell") : null;
          if (!gridRef.current?.contains(cell) || !["f", "Delete"].includes(event.key)) return;
          event.preventDefault();
          onBatchKey(event.key, visibleSelection.cells);
        },
      },
        createElement(SearchField, { store, inputRef: searchRef }),
        items.length > 0 && createElement(LibraryGrid, {
          works: items, gridRef, size, blurMature, aspect: "square", thumbWidth: 384, selection: visibleSelection, locale: "en",
          titleOf: ({ prompt }) => prompt, pickLabel: (title) => `Select ${title}`, onOpen, onFirstUp,
          onSelection: (next) => { onSelection(next); setSelection(next); },
        }),
        visibleSelection.cells.length > 0 && createElement("div", { className: "lb-batch" }),
      ),
      queue && createElement("aside", { className: "qu-panel", role: "complementary" }),
    );
  }
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const render = (items: WorkSummary[]) => act(async () => root!.render(createElement(Fixture, { items })));
  if (queueOpen) await render([]);
  await render(works);
  return { onSelection, onOpen, onFirstUp, onBatchKey, render };
}

const tiles = () => [...host.querySelectorAll<HTMLButtonElement>(".lb-tile")];
it("keeps full grid actions and click-to-open without a floating gallery card", async () => {
  const { onOpen } = await mount();
  const tile = tiles()[0];
  await act(async () => {
    tile.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    tile.focus();
  });
  expect(document.querySelector(".gallery-peek")).toBeNull();
  expect(tile.getAttribute("aria-describedby")).toBe(tile.querySelector(".lb-tile-size")?.id);
  expect(tile.closest(".lb-cell")?.querySelector("a.lb-download")).toBeTruthy();
  expect(tile.closest(".lb-cell")?.querySelectorAll(".lb-review button")).toHaveLength(3);
  await act(async () => tile.click());
  expect(onOpen).toHaveBeenCalledWith(works[0].id, tile);
});

it("does not expose blurred works through hover previews or collapsed stacks", async () => {
  const { render } = await mount(NO_SELECTION, { blurMature: true });
  await render([{ ...works[0], detector_level: 3 }, { ...works[1], prompt: works[0].prompt }, works[2]]);
  expect(tiles()[0].dataset.blurred).toBe("true");
  const hover = (tile: HTMLElement) => act(async () => {
    tile.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
  });
  await hover(tiles()[0]);
  expect(document.querySelector(".gallery-peek")).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>("button.cr-chip[aria-pressed]")!.click());
  expect(host.querySelector<HTMLElement>("[data-stack-representative]")?.dataset.blurred).toBe("true");
});

const search = () => host.querySelector<HTMLInputElement>('[role="searchbox"]')!;
const checks = () => [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
const chosen = () => checks().map(({ checked }) => checked);
const key = async (element: HTMLElement, key: string, options?: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  await act(async () => { element.dispatchEvent(event); });
  return event.defaultPrevented;
};
const click = (element: HTMLElement) => act(async () => { element.click(); });

function galleryLayout({ screenHeight = 340, viewportHeight = 360, screenBorder = 0 } = {}) {
  const grid = host.querySelector<HTMLDivElement>(".lb-grid")!;
  const surface = host.querySelector<HTMLDivElement>(".lb-marquee-surface")!;
  const screen = host.querySelector<HTMLDivElement>(".lb-screen")!;
  const capture = vi.fn();
  const release = vi.fn();
  Object.assign(surface, {
    setPointerCapture: capture,
    hasPointerCapture: vi.fn(() => true),
    releasePointerCapture: release,
  });
  const viewport = document.documentElement;
  vi.spyOn(viewport, "clientWidth", "get").mockReturnValue(320);
  vi.spyOn(viewport, "clientHeight", "get").mockReturnValue(viewportHeight);
  vi.spyOn(screen, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 10, 320, 340));
  vi.spyOn(screen, "clientWidth", "get").mockReturnValue(310);
  vi.spyOn(screen, "clientHeight", "get").mockReturnValue(screenHeight);
  vi.spyOn(screen, "clientTop", "get").mockReturnValue(screenBorder);
  const rectangles = [
    new DOMRect(30, 40, 70, 80), new DOMRect(130, 40, 70, 25), new DOMRect(230, 40, 55, 110),
    new DOMRect(30, 160, 70, 50), new DOMRect(130, 160, 70, 70),
  ];
  const surfaceRect = vi.spyOn(surface, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 30, 290, 210));
  const tileRects = tiles().map((tile, index) => vi.spyOn(tile, "getBoundingClientRect").mockReturnValue(rectangles[index]));
  return { grid, surface, screen, capture, release, surfaceRect, tileRects };
}

function dispatchPointer(element: HTMLElement, type: string, clientX: number, clientY: number, options?: PointerEventInit) {
  return !element.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, pointerType: "mouse", clientX, clientY, ...options,
  }));
}

async function pointer(element: HTMLElement, type: string, clientX: number, clientY: number, options?: PointerEventInit) {
  let prevented = false;
  await act(async () => { prevented = dispatchPointer(element, type, clientX, clientY, options); });
  return prevented;
}

const nextFrame = () => act(async () => { vi.advanceTimersToNextFrame(); });

describe("library grid", () => {
  it("downloads the correct work independently of selection and avoids a second prompt tooltip", async () => {
    const { onOpen, onSelection } = await mount();
    const first = tiles()[0];
    expect(first.hasAttribute("title")).toBe(false);
    const link = first.closest(".lb-cell")!.querySelector<HTMLAnchorElement>("a.lb-download")!;
    expect(link.download).toBe("a.webp");
    expect(link.href).toContain("/works/a/file?format=webp");
    expect(link.tabIndex).toBe(first.tabIndex);
    link.addEventListener("click", e => e.preventDefault());
    await click(link);
    expect(onSelection).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("drags a gallery image by work ID, not the thumbnail URL, without opening or selecting", async () => {
    const { onOpen, onSelection, render } = await mount(NO_SELECTION, { blurMature: true });
    await render([{ ...works[0], detector_level: 3 }, works[1]]);
    const setData = vi.fn();
    const drag = (tile: HTMLButtonElement) => {
      const event = new Event("dragstart", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: { setData } });
      tile.querySelector("img")!.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(drag(tiles()[0])).toBe(true);
    expect(setData).not.toHaveBeenCalled();
    expect(drag(tiles()[1])).toBe(false);
    expect(setData).toHaveBeenCalledExactlyOnceWith(WORK_DRAG, works[1].id);
    expect(onOpen).not.toHaveBeenCalled();
    expect(onSelection).not.toHaveBeenCalled();
  });

  it("exposes separate native controls and preserves thumbnail metadata and the open action", async () => {
    const { onOpen, onSelection } = await mount();
    const first = tiles()[0];
    expect(first.getAttribute("aria-label")).toBe("Prompt 1");
    expect(checks()[0].getAttribute("aria-label")).toBe("Select Prompt 1");
    expect(first.contains(checks()[0])).toBe(false);
    expect(host.querySelector('[role="list"]')?.getAttribute("data-aspect")).toBe("square");
    expect(host.querySelectorAll('[role="listitem"]')).toHaveLength(5);
    expect(document.getElementById(first.getAttribute("aria-describedby")!)?.textContent).toBe("1,200 × 800");
    const image = first.querySelector("img")!;
    expect(image.src).toBe(art.thumbUrl("a", 384));
    expect(image.getAttribute("alt")).toBe("");
    expect([image.width, image.height]).toEqual([1200, 800]);
    expect(await key(first, "Enter")).toBe(false);
    await click(first);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("a", first);
    expect(onSelection).not.toHaveBeenCalled();
  });

  it("keeps checkbox keys native and Space on a tile toggles selection without opening", async () => {
    const { onOpen, onSelection } = await mount();
    expect(await key(checks()[0], " ")).toBe(false);
    expect(await key(checks()[0], "ArrowRight")).toBe(false);
    expect(onSelection).not.toHaveBeenCalled();
    await click(checks()[0]);
    expect(chosen()).toEqual([true, false, false, false, false]);
    expect(host.querySelector(".lb-cell")?.getAttribute("data-selected")).toBe("true");
    await key(tiles()[0], " ", { repeat: true });
    expect(chosen()[0]).toBe(true);
    expect(await key(tiles()[0], " ")).toBe(true);
    expect(chosen()[0]).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("uses Shift-click and Shift arrows to extend selection and clears it on Escape", async () => {
    const { onOpen, onSelection } = await mount();
    const buttons = tiles();
    await key(buttons[0], " ");
    await act(async () => {
      buttons[2].dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
      buttons[2].focus();
    });
    expect(chosen()).toEqual([true, true, true, false, false]);
    await key(buttons[2], "ArrowRight", { shiftKey: true });
    expect(document.activeElement).toBe(buttons[3]);
    expect(chosen()).toEqual([true, true, true, true, false]);
    expect(await key(buttons[3], "Escape")).toBe(true);
    expect(onSelection).toHaveBeenLastCalledWith(NO_SELECTION);
    expect(await key(buttons[3], "Escape")).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("uses the focus before Shift-click on a checkbox with no existing selection", async () => {
    const { onOpen, onSelection } = await mount();
    const third = checks()[2];
    await act(async () => tiles()[0].focus());
    await act(async () => {
      third.dispatchEvent(new PointerEvent("pointerdown", { shiftKey: true, bubbles: true }));
      third.focus();
      third.click();
    });
    expect(onSelection).toHaveBeenCalledExactlyOnceWith({ cells: works.slice(0, 3).map(({ id }) => id), anchor: "a" });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("uses the actual row width for arrows and follows the nearest surviving work across consecutive refreshes", async () => {
    const { onFirstUp, onOpen, onSelection, render } = await mount({ cells: ["a"], anchor: "a" });
    const buttons = tiles();
    const cells = [...host.querySelectorAll('[role="listitem"]')];
    cells.forEach((cell, index) => {
      vi.spyOn(cell, "getBoundingClientRect").mockReturnValue(new DOMRect(
        (index % 2) * 100, Math.floor(index / 2) * 100, 90, 90,
      ));
    });
    await act(async () => buttons[1].focus());
    await key(buttons[1], "ArrowUp");
    expect(onFirstUp).toHaveBeenCalledTimes(1);
    await key(buttons[1], "ArrowDown");
    expect(document.activeElement).toBe(buttons[3]);
    expect(buttons.map(({ tabIndex }) => tabIndex)).toEqual([-1, -1, -1, 0, -1]);
    expect(await key(buttons[3], "Enter")).toBe(false);
    await click(buttons[3]);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("d", buttons[3]);
    await render([works[0], works[4], works[1], works[2]]);
    expect(document.activeElement).toBe(buttons[4]);
    expect(tiles().map(({ tabIndex }) => tabIndex)).toEqual([-1, 0, -1, -1]);
    await render([works[0], works[1], works[2]]);
    expect(document.activeElement).toBe(buttons[1]);
    expect((document.activeElement as HTMLButtonElement).dataset.workId).toBe('b["work"]');
    expect(tiles().map(({ tabIndex }) => tabIndex)).toEqual([-1, 0, -1]);
    await key(buttons[1], "ArrowLeft");
    expect(document.activeElement).toBe(buttons[0]);
    expect(chosen()).toEqual([true, false, false]);
    expect(onSelection).not.toHaveBeenCalled();
    await render([]);
    expect(tiles()).toHaveLength(0);
    expect(document.activeElement).toBe(search());
    expect(onFirstUp).toHaveBeenCalledTimes(1);
  });

  it.each([
    { destination: "an outside control", blurOutside: false },
    { destination: "the document body", blurOutside: true },
  ])("preserves a focused work on reorder and does not restore after focus moves to $destination",
    async ({ blurOutside }) => {
      const { render } = await mount();
      const focused = checks()[2];
      const outside = search();
      await act(async () => focused.focus());
      await render([works[1], works[2], works[0], works[3], works[4]]);
      expect(document.activeElement).toBe(focused);
      await act(async () => {
        outside.focus();
        if (blurOutside) outside.blur();
      });
      await render([works[1], works[3], works[4]]);
      expect(document.activeElement).toBe(blurOutside ? document.body : outside);
      expect(tiles().map(({ tabIndex }) => tabIndex)).toEqual([0, -1, -1]);
    },
  );

  it("selects only visible works with either command modifier", async () => {
    const { onSelection, render } = await mount({ cells: ["missing"], anchor: "missing" });
    await render(works.slice(0, 2));
    expect(await key(tiles()[0], "a", { metaKey: true })).toBe(true);
    expect(onSelection).toHaveBeenLastCalledWith({ cells: ["a", 'b["work"]'], anchor: "a" });
    expect(await key(checks()[0], "a", { ctrlKey: true })).toBe(true);
    expect(chosen()).toEqual([true, true]);
    expect(host.querySelector(".lb-grid")?.getAttribute("data-has-selection")).toBe("true");
  });

  it("starts a marquee beside the only tile when it fills a narrow gallery", async () => {
    const { onSelection, onOpen, render } = await mount(NO_SELECTION, { size: 512 });
    await render([{ ...works[0], width: 512, height: 512 }]);
    const { grid, surface, capture, release, surfaceRect, tileRects } = galleryLayout();
    const column = new DOMRect(20, 38, 290, 290);
    vi.spyOn(grid, "getBoundingClientRect").mockReturnValue(column);
    tileRects[0].mockReturnValue(column);
    const [tile] = tiles();
    expect(tiles()).toHaveLength(1);
    expect(tile.getBoundingClientRect()).toEqual(grid.getBoundingClientRect());
    surfaceRect.mockReturnValue(new DOMRect(12, 30, 306, 306));

    expect(await pointer(surface, "pointerdown", 16, 100, { pointerType: "touch" })).toBe(false);
    expect(capture).not.toHaveBeenCalled();
    expect(await pointer(surface, "pointerdown", 16, 100)).toBe(true);
    expect(capture).toHaveBeenCalledExactlyOnceWith(7);
    await pointer(surface, "pointermove", 60, 120);
    const overlay = surface.querySelector<HTMLElement>(".lb-marquee");
    expect(overlay?.style.left).toBe("4px");
    expect(overlay?.style.top).toBe("70px");
    expect(overlay?.style.width).toBe("44px");
    expect(overlay?.style.height).toBe("20px");
    await pointer(surface, "pointerup", 60, 120);
    expect(release).toHaveBeenCalledExactlyOnceWith(7);
    expect(onSelection).toHaveBeenCalledExactlyOnceWith({ cells: ["a"], anchor: "a" });
    expect(chosen()).toEqual([true]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("uses a new pointerup position and moves focus from search to the first selected work", async () => {
    const { onSelection, onOpen, onBatchKey } = await mount({ cells: ["e"], anchor: "e" });
    const { grid, surface, capture, release } = galleryLayout();
    const focus = vi.spyOn(tiles()[0], "focus");
    search().focus();
    expect(await pointer(grid, "pointerdown", 300, 145)).toBe(true);
    expect(capture).toHaveBeenCalledExactlyOnceWith(7);
    await pointer(grid, "pointermove", 260, 90);
    expect(surface.querySelector(".lb-marquee")).not.toBeNull();
    expect(document.activeElement).toBe(search());
    expect(onSelection).not.toHaveBeenCalled();
    await pointer(grid, "pointerup", 60, 90);
    expect(onSelection).toHaveBeenCalledExactlyOnceWith({ cells: ["a", "c"], anchor: "a" });
    expect(surface.querySelector(".lb-marquee")).toBeNull();
    expect(release).toHaveBeenCalledExactlyOnceWith(7);
    expect(onOpen).not.toHaveBeenCalled();
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    expect(document.activeElement).toBe(tiles()[0]);
    expect(await key(tiles()[0], "f")).toBe(true);
    expect(onBatchKey).toHaveBeenLastCalledWith("f", ["a", "c"]);
    expect(await key(tiles()[0], "Delete")).toBe(true);
    expect(onBatchKey).toHaveBeenLastCalledWith("Delete", ["a", "c"]);
    expect(await key(tiles()[0], "ArrowRight")).toBe(true);
    expect(document.activeElement).toBe(tiles()[1]);
    expect(await key(tiles()[1], "a", { ctrlKey: true })).toBe(true);
    expect(onSelection).toHaveBeenLastCalledWith({ cells: works.map(({ id }) => id), anchor: "a" });
  });

  it("keeps selection and focus when the first measured marquee has not committed at pointerup", async () => {
    const { onSelection } = await mount({ cells: ["e"], anchor: "e" });
    const { grid, surface, release, tileRects } = galleryLayout();
    search().focus();
    await pointer(grid, "pointerdown", 215, 130);
    await act(async () => {
      dispatchPointer(grid, "pointermove", 40, 45);
      expect(tileRects[0]).toHaveBeenCalled();
      expect(surface.querySelector(".lb-marquee")).toBeNull();
      dispatchPointer(grid, "pointerup", 40, 45);
    });
    expect(release).toHaveBeenCalledExactlyOnceWith(7);
    expect(surface.querySelector(".lb-marquee")).toBeNull();
    expect(onSelection).not.toHaveBeenCalled();
    expect(chosen()).toEqual([false, false, false, false, true]);
    expect(document.activeElement).toBe(search());
  });

  it("focuses the work tile after marquee selection expands its collapsed stack", async () => {
    const { onSelection, render } = await mount();
    await render([works[0], { ...works[1], prompt: works[0].prompt }, ...works.slice(2)]);
    await click(host.querySelector<HTMLButtonElement>("button[aria-pressed]")!);
    const { grid } = galleryLayout();
    expect(tiles()[0].dataset.stackRepresentative).toBe("a");
    expect(tiles()).toHaveLength(4);
    search().focus();
    await pointer(grid, "pointerdown", 25, 135);
    await pointer(grid, "pointermove", 80, 70);
    await pointer(grid, "pointerup", 80, 70);
    expect(onSelection).toHaveBeenCalledExactlyOnceWith({ cells: ["a"], anchor: "a" });
    expect(tiles()).toHaveLength(5);
    expect(tiles()[0].dataset.workId).toBe("a");
    expect(document.activeElement).toBe(tiles()[0]);
  });

  it.each([
    { startX: 215, keepsRepresentative: false, expected: NO_SELECTION },
    { startX: 120, keepsRepresentative: true, expected: { cells: [works[1].id], anchor: works[1].id } },
  ])("omits hidden members from a committed marquee after a stack collapses (keeps representative: $keepsRepresentative)",
    async ({ startX, expected }) => {
      vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
      const { onSelection, render } = await mount({ cells: ["a"], anchor: "a" });
      const stack = works.slice(0, 3).map((work) => ({ ...work, prompt: works[0].prompt }));
      await render(stack);
      await click(host.querySelector<HTMLButtonElement>("button[aria-pressed]")!);
      expect(tiles().map((tile) => tile.dataset.workId)).toEqual(stack.map(({ id }) => id));
      const { surface, surfaceRect } = galleryLayout();

      await pointer(surface, "pointerdown", startX, 135);
      await pointer(surface, "pointermove", 270, 45);
      const overlay = surface.querySelector(".lb-marquee");
      expect(overlay).not.toBeNull();
      await render(stack.slice(1));
      expect(tiles().map((tile) => tile.dataset.stackRepresentative)).toEqual([stack[1].id]);
      expect(surface.querySelector(".lb-marquee")).toBe(overlay);

      surfaceRect.mockClear();
      await pointer(surface, "pointerup", 270, 45);
      expect(surfaceRect).not.toHaveBeenCalled();
      expect(onSelection).toHaveBeenCalledExactlyOnceWith(expected);
    },
  );

  it.each([
    { limit: "scrollport", screenHeight: 120, viewportHeight: 360, screenBorder: 4 },
    { limit: "viewport", screenHeight: 260, viewportHeight: 165, screenBorder: 4 },
  ])("clips both the overlay and captured hit test at the $limit at 125%", async (layout) => {
    const { onSelection } = await mount();
    document.documentElement.style.zoom = "1.25";
    const { grid, surface, tileRects } = galleryLayout(layout);
    tileRects[4].mockReturnValue(new DOMRect(130, 165, 70, 70));
    await pointer(grid, "pointerdown", 215, 145);
    await pointer(grid, "pointermove", 50, 225);
    const overlay = surface.querySelector<HTMLElement>(".lb-marquee");
    expect(overlay?.style.left).toBe("24px");
    expect(overlay?.style.top).toBe("92px");
    expect(overlay?.style.width).toBe("132px");
    expect(overlay?.style.height).toBe("16px");
    await pointer(grid, "pointerup", 50, 225);
    expect(onSelection).toHaveBeenCalledExactlyOnceWith({ cells: ["d"], anchor: "d" });
  });

  it.each([
    { endX: 70, path: "0px 0px, 35px 0px, 35px 10px, 0px 10px, 0px 0px, 0 0", expected: NO_SELECTION },
    { endX: 95, path: "0px 0px, 60px 0px, 60px 10px, 0px 10px, 0px 0px, 0 0, 50px 10px, 60px 10px, 60px 60px, 50px 60px, 50px 10px, 0 0",
      expected: { cells: ["d"], anchor: "d" } },
  ])("cuts the sticky panel out of the overlay and only selects exposed tile area (x=$endX)",
    async ({ endX, path, expected }) => {
      const { onSelection } = await mount({ cells: ["e"], anchor: "e" });
      const { grid, surface, screen } = galleryLayout();
      const panel = screen.querySelector(".lb-batch")!;
      vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(new DOMRect(25, 155, 60, 60));
      await pointer(grid, "pointerdown", 35, 145);
      await pointer(grid, "pointermove", endX, 205);
      const overlay = surface.querySelector<HTMLElement>(".lb-marquee");
      expect(overlay?.style.height).toBe("60px");
      expect(overlay?.style.clipPath).toBe(`polygon(evenodd, 0 0, ${path})`);
      await pointer(grid, "pointerup", endX, 205);
      expect(onSelection).toHaveBeenCalledExactlyOnceWith(expected);
    },
  );

  it.each([
    { queueLeft: 225, batchWidth: 0, exposedWidth: 10, expected: NO_SELECTION },
    { queueLeft: 250, batchWidth: 0, exposedWidth: 35, expected: { cells: ["c"], anchor: "c" } },
    { queueLeft: 250, batchWidth: 40, exposedWidth: 10, expected: NO_SELECTION },
  ])("clips the queue and batch panel together ($queueLeft, $batchWidth)", async ({ queueLeft, batchWidth, exposedWidth, expected }) => {
    const { onSelection } = await mount({ cells: ["e"], anchor: "e" }, { queueOpen: true });
    const { grid, surface, screen } = galleryLayout();
    vi.spyOn(host.querySelector(".qu-panel")!, "getBoundingClientRect").mockReturnValue(new DOMRect(queueLeft, 20, 320 - queueLeft, 160));
    vi.spyOn(screen.querySelector(".lb-batch")!, "getBoundingClientRect").mockReturnValue(new DOMRect(225, 70, batchWidth, 90));
    await pointer(grid, "pointerdown", 215, 145);
    await pointer(grid, "pointermove", 290, 80);
    expect(surface.querySelector<HTMLElement>(".lb-marquee")?.style.clipPath).toBe(
      `polygon(evenodd, 0 0, 0px 0px, ${exposedWidth}px 0px, ${exposedWidth}px 65px, 0px 65px, 0px 0px, 0 0)`,
    );
    await pointer(grid, "pointerup", 290, 80);
    expect(onSelection).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it.each(["removed", "moved", "removed between frames", "removed before a pending commit"])(
    "keeps the overlay and hits in sync when the sticky panel is %s", async (change) => {
      vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
      const { onSelection, render } = await mount({ cells: ["e"], anchor: "e" });
      const { grid, surface, screen, surfaceRect } = galleryLayout();
      const panel = screen.querySelector(".lb-batch")!;
      const panelRect = vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(new DOMRect(25, 155, 60, 60));
      await pointer(grid, "pointerdown", 35, 145);
      await pointer(grid, "pointermove", 70, 205);
      expect(surface.querySelector<HTMLElement>(".lb-marquee")?.style.clipPath).toContain("polygon");
      if (change === "moved") {
        panelRect.mockReturnValue(new DOMRect(125, 155, 60, 60));
      } else {
        await render(works.filter(({ id }) => id !== "e"));
        expect(screen.querySelector(".lb-batch")).toBeNull();
      }
      const usesShown = change === "removed between frames" || change === "removed before a pending commit";
      if (usesShown) {
        expect(surface.querySelector<HTMLElement>(".lb-marquee")?.style.clipPath).toContain("polygon");
      } else {
        await nextFrame();
        expect(surface.querySelector<HTMLElement>(".lb-marquee")?.style.clipPath).toBe("");
      }
      expect(onSelection).not.toHaveBeenCalled();
      await act(async () => {
        if (change === "removed before a pending commit") {
          surfaceRect.mockClear();
          vi.advanceTimersToNextFrame();
          expect(surfaceRect).toHaveBeenCalled();
          expect(surface.querySelector<HTMLElement>(".lb-marquee")?.style.clipPath).toContain("polygon");
        }
        dispatchPointer(grid, "pointerup", 70, 205);
      });
      expect(onSelection).toHaveBeenCalledExactlyOnceWith(usesShown ? NO_SELECTION : { cells: ["d"], anchor: "d" });
      surfaceRect.mockClear();
      await nextFrame();
      expect(surfaceRect).not.toHaveBeenCalled();
    },
  );

  it.each(["keyup", "new keydown", "blur", "keyup after unmount"])("consumes the held Escape before the earlier queue layer until %s", async (release) => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    const { onSelection, render } = await mount({ cells: ["e"], anchor: "e" }, { words: "sunset", queueOpen: true });
    const { grid, surface, surfaceRect } = galleryLayout();
    const input = search();
    const queue = () => host.querySelector(".qu-panel");
    input.focus();
    await pointer(grid, "pointerdown", 215, 130);
    await pointer(grid, "pointermove", 40, 45);
    expect(surface.querySelector(".lb-marquee")).not.toBeNull();
    const openPanel = queue();
    expect(openPanel).not.toBeNull();
    for (const repeat of [false, true, true]) {
      expect(await key(input, "Escape", { repeat })).toBe(true);
      expect(queue()).toBe(openPanel);
      expect(input.value).toBe("sunset");
      expect(document.activeElement).toBe(input);
      expect(chosen()).toEqual([false, false, false, false, true]);
      expect(onSelection).not.toHaveBeenCalled();
      expect(surface.querySelector(".lb-marquee")).toBeNull();
    }
    surfaceRect.mockClear();
    await nextFrame();
    expect(surfaceRect).not.toHaveBeenCalled();
    await pointer(grid, "pointerup", 40, 45);
    expect(onSelection).not.toHaveBeenCalled();

    if (release === "keyup after unmount") {
      await render([]);
      expect(grid.isConnected).toBe(false);
      expect(document.activeElement).toBe(input);
      expect(await key(input, "Escape", { repeat: true })).toBe(true);
      expect(queue()).toBe(openPanel);
      expect(input.value).toBe("sunset");
      expect(document.activeElement).toBe(input);
      expect(onSelection).not.toHaveBeenCalled();
    }
    if (release === "keyup" || release === "keyup after unmount") {
      await act(async () => { input.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape", bubbles: true })); });
    } else if (release === "blur") {
      await act(async () => { window.dispatchEvent(new Event("blur")); });
    }
    expect(await key(input, "Escape", { repeat: release === "keyup" || release === "blur" })).toBe(true);
    expect(queue()).toBeNull();
    expect(input.value).toBe("sunset");
    expect(document.activeElement).toBe(input);
    expect(onSelection).not.toHaveBeenCalled();
    expect(await key(input, "Escape")).toBe(true);
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(onSelection).not.toHaveBeenCalled();
  });

  it("still clears grid selection on a repeated Escape outside a marquee", async () => {
    const { onSelection } = await mount({ cells: ["e"], anchor: "e" });
    expect(await key(tiles()[0], "Escape", { repeat: true })).toBe(true);
    expect(onSelection).toHaveBeenCalledExactlyOnceWith(NO_SELECTION);
  });

  it.each(["pointercancel", "lostpointercapture"])("keeps selection and search focus after %s", async (cancel) => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    const { onSelection } = await mount({ cells: ["e"], anchor: "e" });
    const { grid, surface, surfaceRect } = galleryLayout();
    search().focus();
    await pointer(grid, "pointerdown", 215, 130);
    await pointer(grid, "pointermove", 40, 45);
    expect(surface.querySelector(".lb-marquee")).not.toBeNull();
    await pointer(grid, cancel, 40, 45);
    surfaceRect.mockClear();
    await nextFrame();
    expect(surfaceRect).not.toHaveBeenCalled();
    await pointer(grid, "pointerup", 40, 45);
    expect(surface.querySelector(".lb-marquee")).toBeNull();
    expect(document.activeElement).toBe(search());
    expect(onSelection).not.toHaveBeenCalled();
    expect(chosen()).toEqual([false, false, false, false, true]);
  });

  it("stops measuring the active marquee when the grid unmounts", async () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    const { onSelection, render } = await mount();
    const { grid, surface, surfaceRect } = galleryLayout();
    await pointer(grid, "pointerdown", 215, 130);
    await pointer(grid, "pointermove", 40, 45);
    expect(surface.querySelector(".lb-marquee")).not.toBeNull();
    await render([]);
    surfaceRect.mockClear();
    await nextFrame();
    expect(surfaceRect).not.toHaveBeenCalled();
    expect(onSelection).not.toHaveBeenCalled();
  });

  it.each([true, false])("omits filtered works from the marquee (with a scroll frame: %s)", async (scroll) => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    const { onSelection, render } = await mount();
    const { grid, surface, surfaceRect, tileRects } = galleryLayout();
    await pointer(grid, "pointerdown", 215, 130);
    await pointer(grid, "pointermove", 40, 50);
    await render(works.filter(({ id }) => id !== "a"));
    if (scroll) {
      surfaceRect.mockReturnValue(new DOMRect(20, 90, 290, 210));
      tileRects[1].mockReturnValue(new DOMRect(130, 100, 70, 25));
      tileRects[2].mockReturnValue(new DOMRect(230, 100, 55, 110));
      tileRects[3].mockReturnValue(new DOMRect(30, 220, 70, 50));
      tileRects[4].mockReturnValue(new DOMRect(130, 220, 70, 70));
      await nextFrame();
      expect(surface.querySelector<HTMLElement>(".lb-marquee")?.style.height).toBe("100px");
    }
    await pointer(grid, "pointerup", 40, 50);
    expect(onSelection).toHaveBeenCalledExactlyOnceWith({ cells: ['b["work"]'], anchor: 'b["work"]' });
  });

  it("leaves tile clicks, touch scrolling and search focus on a background click alone", async () => {
    const { onSelection, onOpen } = await mount({ cells: ["e"], anchor: "e" });
    const { grid, capture } = galleryLayout();
    expect(await pointer(grid, "pointerdown", 215, 130, { pointerType: "touch" })).toBe(false);
    expect(await pointer(tiles()[0], "pointerdown", 40, 45)).toBe(false);
    expect(capture).not.toHaveBeenCalled();
    await click(tiles()[0]);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("a", tiles()[0]);
    search().focus();
    await pointer(grid, "pointerdown", 215, 130);
    await pointer(grid, "pointerup", 216, 130);
    expect(document.activeElement).toBe(search());
    expect(onSelection).not.toHaveBeenCalled();
    expect(chosen()).toEqual([false, false, false, false, true]);
  });
});
