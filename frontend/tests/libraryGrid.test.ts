import { act, createElement, useLayoutEffect, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_SELECTION, type Selection } from "../src/components/create/feedLogic";
import LibraryGrid from "../src/components/library/LibraryGrid";
import { art, type WorkSummary } from "../src/lib/art";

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(initial: Selection = NO_SELECTION) {
  const onOpen = vi.fn();
  const onSelection = vi.fn();
  const onFirstUp = vi.fn();
  function Fixture({ items }: { items: WorkSummary[] }) {
    const gridRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLButtonElement>(null);
    const [selection, setSelection] = useState(initial);
    useLayoutEffect(() => {
      if (items.length === 0) searchRef.current?.focus();
    }, [items.length]);
    return createElement("div", null,
      createElement("button", { ref: searchRef, type: "button" }, "Search"),
      items.length > 0 && createElement(LibraryGrid, {
        works: items, gridRef, size: 192, aspect: "square", thumbWidth: 384, selection, locale: "en",
        titleOf: ({ prompt }) => prompt, pickLabel: (title) => `Select ${title}`, onOpen, onFirstUp,
        onSelection: (next) => { onSelection(next); setSelection(next); },
      }),
    );
  }
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const render = (items: WorkSummary[]) => act(async () => root!.render(createElement(Fixture, { items })));
  await render(works);
  return { onSelection, onOpen, onFirstUp, render };
}

const tiles = () => [...host.querySelectorAll<HTMLButtonElement>(".lb-tile")];
const checks = () => [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
const chosen = () => checks().map(({ checked }) => checked);
const key = async (element: HTMLElement, key: string, options?: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  await act(async () => { element.dispatchEvent(event); });
  return event.defaultPrevented;
};
const click = (element: HTMLElement) => act(async () => { element.click(); });

describe("library grid", () => {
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
    expect(document.activeElement).toBe(host.querySelector("button"));
    expect(onFirstUp).toHaveBeenCalledTimes(1);
  });

  it.each([
    { destination: "an outside control", blurOutside: false },
    { destination: "the document body", blurOutside: true },
  ])("preserves a focused work on reorder and does not restore after focus moves to $destination",
    async ({ blurOutside }) => {
      const { render } = await mount();
      const focused = checks()[2];
      const outside = host.querySelector("button")!;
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
});
