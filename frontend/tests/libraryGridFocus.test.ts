import { StrictMode, act, createElement, createRef, useLayoutEffect, type RefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LibraryGrid from "../src/components/library/LibraryGrid";
import type { WorkSummary } from "../src/lib/art";

const allWorks: WorkSummary[] = ["a", "b", "c", "d", "e"].map((id) => ({
  id, prompt: id, width: 1200, height: 800, seed: 1, model: "test", operation: "create",
  created_at: 1, parent: null, task: null, favorite: false, disliked: false,
}));

let host: HTMLDivElement;
let root: Root;
let gridRef: RefObject<HTMLDivElement | null>;
const tile = (id: string) => host.querySelector<HTMLButtonElement>(`button[data-work-id="${id}"]`)!;
const settings = () => host.querySelector<HTMLButtonElement>("#settings")!;
const focus = (element: HTMLElement) => act(() => element.focus());
const onSelection = vi.fn();

function Fixture({ ids, showSettings }: { ids: string[]; showSettings: boolean }) {
  useLayoutEffect(() => {
    if (ids.length === 0) host.querySelector<HTMLButtonElement>("#clear-search")?.focus();
  }, [ids.length]);

  return createElement("main", null,
    showSettings && createElement("button", { id: "settings", type: "button" }, "Settings"),
    createElement(LibraryGrid, {
      works: ids.map((id) => allWorks.find((work) => work.id === id)!), gridRef,
      size: 192, aspect: "square", thumbWidth: 384, locale: "en",
      selection: { cells: ["a"], anchor: "a" }, onSelection,
      onOpen: () => undefined, onFirstUp: () => settings()?.focus(),
      titleOf: ({ prompt }) => prompt, pickLabel: (title) => `Select ${title}`,
    }),
    ids.length === 0 && createElement("button", { id: "clear-search", type: "button" }, "Clear search"));
}

const render = (ids: string[], showSettings = true) => act(() => {
  root.render(createElement(StrictMode, null, createElement(Fixture, { ids, showSettings })));
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onSelection.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  gridRef = createRef<HTMLDivElement>();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("Library grid focus after refresh", () => {
  it("recovers through two updates using the previous order and leaves selection alone", () => {
    render(["a", "b", "c", "d", "e"]);
    focus(tile("c"));

    render(["e", "d", "a", "b"]);
    expect(document.activeElement).toBe(tile("d"));
    expect(tile("d").tabIndex).toBe(0);
    expect(tile("e").tabIndex).toBe(-1);

    render(["b", "a", "e"]);
    expect(document.activeElement).toBe(tile("a"));
    expect(tile("a").tabIndex).toBe(0);
    expect(tile("b").tabIndex).toBe(-1);
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Select a"]')?.checked).toBe(true);
    expect(onSelection).not.toHaveBeenCalled();
  });

  it("keeps focus on the settings sibling reached via ArrowUp", () => {
    render(["a", "b", "c"]);
    focus(tile("a"));
    act(() => {
      tile("a").dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowUp", bubbles: true, cancelable: true,
      }));
    });
    expect(document.activeElement).toBe(settings());

    render(["b", "c"]);
    expect(document.activeElement).toBe(settings());
    expect(tile("b").tabIndex).toBe(0);
  });

  it("does not recover a stale tile when the focused settings sibling also disappears", () => {
    render(["a", "b", "c"]);
    focus(tile("b"));
    focus(settings());

    render(["a", "c"], false);
    expect(document.activeElement).toBe(document.body);
    expect(tile("a").tabIndex).toBe(0);
  });

  it("lets the parent manage focus when the grid empties and later repopulates", () => {
    render(["a", "b"]);
    focus(tile("b"));

    render([]);
    expect(document.activeElement?.textContent).toBe("Clear search");
    expect(host.querySelector(".lb-tile")).toBeNull();

    render(["c"]);
    expect(document.activeElement).toBe(document.body);
    expect(tile("c").tabIndex).toBe(0);
  });
});

it("loads only the hovered animation and restores the static tile on failure or leave", () => {
  render(["a","b"]);
  const picture = tile("a").querySelector("img")!;
  const gif = () => host.querySelector<HTMLImageElement>('img[src$="/progress.gif"]');
  const enter = () => act(() => {picture.dispatchEvent(new PointerEvent("pointerover", {bubbles:true,pointerType:"mouse"}));});
  expect(gif()).toBeNull();
  enter();
  expect(gif()?.src).toContain("/works/a/progress.gif");
  act(() => {gif()!.dispatchEvent(new Event("error"));});
  expect(gif()).toBeNull();
  enter();
  act(() => {gif()!.dispatchEvent(new Event("load"));});
  expect(picture.style.opacity).toBe("0");
  act(() => {picture.dispatchEvent(new PointerEvent("pointerout", {bubbles:true,pointerType:"mouse"}));});
  expect(gif()).toBeNull();
  expect(picture.style.opacity).not.toBe("0");
});
