import { createInstance } from "i18next";
import { act, createElement, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_SELECTION, pruned, type Selection } from "../src/components/create/feedLogic";
import LibraryGrid from "../src/components/library/LibraryGrid";
import { exactPromptStacks } from "../src/components/library/libraryGrouping";
import { art, type WorkSummary } from "../src/lib/art";

const work = (id: string, prompt: string, width = 1200): WorkSummary => Object.freeze({
  id, prompt, width, height: 800, created_at: 1, model: "test", operation: "create",
  seed: 1, parent: null, task: null, favorite: false, disliked: false,
});
const first = work("first", "  Cafe\u0301 at dusk\n");
const second = work("second", "Café at dusk");
const third = work("third", "\tCafé at dusk ");
const other = work("other", "Night sky");
const caseVariant = work("case", "café at dusk");
const spaceVariant = work("space", "Café  at dusk");
const blank = work("blank", " ");
const alsoBlank = work("blank-2", "\n");
const hidden = work("hidden", second.prompt);
const unready = work("unready", second.prompt, 0);
const loaded = [other, first, caseVariant, second, spaceVariant, hidden, third, blank, alsoBlank, unready];
const visibleIds = (items: WorkSummary[]) => items.filter(({ id }) => id !== hidden.id).map(({ id }) => id);

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function mount(initial: Selection = NO_SELECTION, groupByDate = false) {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: {} } } });
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", request);
  const onSelection = vi.fn();
  const onOpen = vi.fn();
  function Fixture({ items }: { items: WorkSummary[] }) {
    const gridRef = useRef<HTMLDivElement>(null);
    const [selection, setSelection] = useState(initial);
    const visibleWorks = items.filter(({ id }) => id !== hidden.id);
    const visibleSelection = pruned(selection, visibleWorks.map(({ id }) => id));
    if (visibleSelection !== selection) setSelection(visibleSelection);
    return createElement(LibraryGrid, {
      works: visibleWorks, gridRef, groupByDate, selection: visibleSelection, onOpen, locale: "en",
      size: 192, aspect: "square", thumbWidth: 384, onFirstUp: () => {},
      titleOf: ({ prompt }) => prompt, pickLabel: (title) => `Select ${title}`,
      onSelection: (next) => { onSelection(next); setSelection(next); },
    });
  }
  const render = (items: WorkSummary[]) => act(async () => root.render(
    createElement(I18nextProvider, { i18n }, createElement(Fixture, { items })),
  ));
  await render(loaded);
  return { onSelection, onOpen, render, request };
}

const tiles = () => [...host.querySelectorAll<HTMLButtonElement>(".lb-tile[data-work-id]")];
const renderedIds = () => tiles().map(({ dataset }) => dataset.workId);
const button = (label: string) => [...host.querySelectorAll("button")].find((one) => (one.getAttribute("aria-label") ?? one.textContent) === label)!;
const groupToggle = () => button("Stack identical prompts");
const expand = () => host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
const click = (element: HTMLButtonElement) => act(async () => element.click());
const key = async (element: HTMLElement, key: string, options?: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  await act(async () => { element.dispatchEvent(event); });
  return event.defaultPrevented;
};

describe("Works exact-prompt stacks", () => {
  it("uses NFC and edge trimming only, keeping the first ready work and original member order", () => {
    expect(exactPromptStacks([third, other, caseVariant, first, blank, unready, second, alsoBlank, spaceVariant])).toEqual([{
      id: "stack:Café at dusk", representative: third, workIds: ["third", "first", "second"], count: 3,
    }]);
  });

  it("is opt-in, expands with native keyboard activation and disbands without changing works or selection", async () => {
    const { onSelection, onOpen, request } = await mount();
    expect(renderedIds()).toEqual(visibleIds(loaded));
    await click(groupToggle());
    expect(groupToggle().getAttribute("aria-pressed")).toBe("true");
    expect(renderedIds()).toEqual(visibleIds(loaded).filter((id) => !["first", "second", "third"].includes(id)));
    expect(expand().getAttribute("aria-label")).toBe("Show stack (3)");
    expect(expand().querySelector("img")?.src).toBe(art.thumbUrl(first.id, 384));
    expect(expand().closest('[role="group"]')?.getAttribute("aria-label")).toBe(first.prompt);

    await act(async () => tiles()[0].focus());
    expect(await key(tiles()[0], "ArrowRight")).toBe(true);
    expect(document.activeElement).toBe(expand());
    expect(await key(expand(), "Enter")).toBe(false);
    await click(expand());
    expect(renderedIds()).toEqual(visibleIds([other, first, second, third, caseVariant, spaceVariant, blank, alsoBlank, unready]));
    expect(document.activeElement).toBe(tiles()[1]);
    expect(tiles()[1].getAttribute("aria-label")).toBe(first.prompt);
    const members = [...host.querySelectorAll<HTMLElement>("[data-stack]")];
    expect(members.map(el => el.dataset.stackPosition)).toEqual(["first", "middle", "last"]);
    expect(new Set(members.map(el => el.dataset.stack)).size).toBe(1);
    expect(members.map(el => el.querySelector(".lb-stack-index span")?.textContent)).toEqual(["1 / 3", "2 / 3", "3 / 3"]);
    await click(button("Collapse stack (3)"));
    expect(document.activeElement).toBe(expand());
    expect(host.querySelector("[data-stack]")).toBeNull();
    expect(expand().getAttribute("aria-label")).toBe("Show stack (3)");
    await click(expand());
    await click(button("Disband stack"));
    expect(renderedIds()).toEqual(visibleIds(loaded));
    expect(button("Disband stack")).toBeUndefined();
    expect(document.activeElement).toBe(tiles()[1]);
    expect(onSelection).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("lays out 49 frames at the cover date, then the neighbouring stack, preserving original dates for Lightbox", async () => {
    const { render, onOpen, onSelection } = await mount(NO_SELECTION, true);
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    const photos = Array.from({ length: 49 }, (_, i) => ({
      ...work("a" + i, "forest"), created_at: i ? yesterday.getTime() : today.getTime(),
    }));
    const b1 = { ...work("b1", "sunset"), created_at: yesterday.getTime() };
    const b2 = { ...b1, id: "b2" };
    const solo = { ...other, created_at: yesterday.getTime() };
    await render([photos[0], b1, photos[1], solo, ...photos.slice(2), b2]);
    await click(groupToggle());
    await click(button("Show stack (49)"));
    expect(renderedIds()).toEqual([...photos, solo].map(w => w.id));
    const headings = host.querySelectorAll(".lb-date-head");
    expect([...headings].map(h => h.textContent)).toEqual(["Today", "Yesterday"]);
    expect(headings[1].previousElementSibling).toBe(tiles()[48].parentElement);
    expect(host.querySelectorAll("[data-stack-join]")).toHaveLength(48);
    await click(tiles()[1]);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("a1", tiles()[1], [...photos, b1, b2, solo]);
    await click(button("Show stack (2)"));
    expect(renderedIds()).toEqual([...photos, b1, b2, solo].map(w => w.id));
    expect(tiles()[48].parentElement?.dataset.stack).not.toBe(tiles()[49].parentElement?.dataset.stack);
    expect(tiles()[48].parentElement?.dataset.stackJoin).toBeUndefined();
    await act(async () => tiles()[0].focus());
    await key(tiles()[0], "ArrowRight", { shiftKey: true });
    expect(document.activeElement).toBe(tiles()[1]);
    expect(onSelection).toHaveBeenLastCalledWith({ anchor: "a0", cells: ["a0", "a1"] });
    await act(async () => {
      tiles()[48].dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    });
    expect(onSelection).toHaveBeenLastCalledWith({ anchor: "a0", cells: photos.map(w => w.id) });
    await key(tiles()[1], "Escape");
    await click(button("Collapse stack (49)"));
    expect(renderedIds()).toEqual(["b1", "b2", "other"]);
  });

  it("navigates by virtual rows without inserting a day break between a cover and its members", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const { render } = await mount(NO_SELECTION, true);
    host.className = "lb-screen";
    Object.defineProperty(host, "clientHeight", { value: 450 });
    const grid = host.querySelector<HTMLElement>(".lb-grid")!;
    Object.defineProperty(grid, "clientWidth", { value: 600 });
    grid.style.columnGap = "8px";
    const older = Array.from({ length: 150 }, (_, i) => work("old-" + i, "other " + i));
    await render([{ ...first, created_at: 86401 }, older[0], second, ...older.slice(1)]);
    await click(groupToggle());
    await click(expand());
    expect(tiles().length).toBeLessThan(150);
    const headings = host.querySelectorAll(".lb-date-head");
    expect(headings[1].previousElementSibling).toBe(tiles()[1].parentElement);
    expect(grid.style.gridTemplateColumns).toContain("repeat(3,");
    await key(tiles()[1], "ArrowDown");
    expect(document.activeElement).toBe(tiles()[3]);
    await key(tiles()[4], "ArrowUp");
    expect(document.activeElement).toBe(tiles()[1]);
    expect(tiles()[1].dataset.workId).toBe(second.id);
  });

  it("reveals selected members and selects only real loaded IDs, preserving focus and selection through filters", async () => {
    const { onSelection, render, request } = await mount({ cells: [second.id], anchor: second.id });
    await click(groupToggle());
    expect(renderedIds()).toEqual(visibleIds([other, first, second, third, caseVariant, spaceVariant, blank, alsoBlank, unready]));
    const selectedTile = tiles().find((tile) => tile.dataset.workId === second.id)!;
    expect(selectedTile.parentElement?.dataset.selected).toBe("true");
    await act(async () => selectedTile.focus());
    await render(loaded.filter((item) => item !== first));
    expect(document.activeElement).toBe(selectedTile);
    expect(onSelection).not.toHaveBeenCalled();
    expect(await key(selectedTile, "Escape")).toBe(true);
    expect(expand().getAttribute("aria-label")).toBe("Show stack (2)");
    expect(renderedIds()).not.toContain(third.id);

    await act(async () => expand().focus());
    expect(await key(expand(), "a", { ctrlKey: true })).toBe(true);
    const ids = visibleIds([other, caseVariant, second, third, spaceVariant, blank, alsoBlank, unready]);
    expect(onSelection).toHaveBeenLastCalledWith({ cells: ids, anchor: other.id });
    expect(renderedIds()).toEqual(ids);
    expect(tiles().every((tile) => tile.parentElement?.dataset.selected === "true")).toBe(true);
    expect((document.activeElement as HTMLElement).dataset.workId).toBe(second.id);
    expect(request).not.toHaveBeenCalled();
  });

  it("forgets disband and expansion when their candidate disappears; opting out also resets the view", async () => {
    const { render, onSelection, request } = await mount();
    await click(groupToggle());
    await click(button("Disband stack"));
    expect(renderedIds()).toEqual(visibleIds(loaded));
    await render([other, third, hidden, unready]);
    expect(renderedIds()).toEqual([other.id, third.id, unready.id]);
    expect(expand()).toBeNull();
    await render([other, third, second, hidden, unready]);
    expect(expand().querySelector("img")?.src).toBe(art.thumbUrl(third.id, 384));
    await click(expand());
    await render([other, third]);
    expect(document.activeElement).toBe(tiles()[1]);
    await render(loaded);
    expect(expand().getAttribute("aria-label")).toBe("Show stack (3)");
    await click(expand());
    await click(groupToggle());
    expect(renderedIds()).toEqual(visibleIds(loaded));
    await click(groupToggle());
    expect(expand().getAttribute("aria-label")).toBe("Show stack (3)");
    expect(onSelection).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps flat-grid focus on the nearest surviving tile when a focused checkbox is filtered out", async () => {
    const { render, onSelection } = await mount();
    const checkbox = tiles()[3].parentElement!.querySelector("input")!;
    await act(async () => checkbox.focus());
    await render(loaded.filter((item) => item !== second));
    const nextTile = tiles().find((tile) => tile.dataset.workId === spaceVariant.id);
    expect(document.activeElement).toBe(nextTile);
    expect(onSelection).not.toHaveBeenCalled();
  });
});
