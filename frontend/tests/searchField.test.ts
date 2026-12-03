import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchField } from "../src/components/create/search/SearchBar";
import { createWorksSearch } from "../src/components/create/search/searchStore";
import { art } from "../src/lib/art";

const labels = { field: "Search by prompt words", placeholder: "Words from the prompt", clear: "Clear search words" };
const filters = { rating: "liked", models: ["model"], operations: ["refine"], when: "week", scope: "project", sort: "recent" } as const;
let host: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(words: string, callbacks = true) {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: { create: { search: labels } } } } });
  vi.useFakeTimers();
  const store = createWorksSearch({ alwaysOpen: true });
  const state = { ...filters, models: [...filters.models], operations: [...filters.operations], words };
  store.setState({ state, projectId: "project-a", chipOrder: ["model:model", "rating:liked"] });
  const onDown = vi.fn();
  const onEscape = vi.fn();
  const onOuterKey = vi.fn();
  const inputRef = createRef<HTMLInputElement>();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(I18nextProvider, { i18n },
      createElement("div", { onKeyDown: onOuterKey }, createElement(SearchField, {
        store, inputRef, ...(callbacks ? { onDown, onEscape } : {}),
      }))));
  });
  return { store, input: inputRef.current!, onDown, onEscape, onOuterKey };
}

async function key(input: HTMLInputElement, key: string, isComposing = false) {
  const event = new KeyboardEvent("keydown", { key, isComposing, bubbles: true, cancelable: true });
  await act(async () => { input.dispatchEvent(event); });
  return event.defaultPrevented;
}

describe("work search field", () => {
  it("names the input and clear button and restores input focus on clear", async () => {
    const { store, input } = await mount("red lake");
    expect(input.getAttribute("role")).toBe("searchbox");
    expect(input.getAttribute("aria-label")).toBe(labels.field);
    expect(input.placeholder).toBe(labels.placeholder);
    const clear = host.querySelector<HTMLButtonElement>(`button[aria-label="${labels.clear}"]`)!;
    expect(clear.type).toBe("button");
    clear.focus();
    await act(async () => clear.click());
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("");
    expect(store.getState().state).toEqual({ ...filters, words: "" });
    expect(host.contains(clear)).toBe(false);
  });

  it("clears only words on the first Escape and hands the second to the container", async () => {
    const { store, input, onEscape, onOuterKey } = await mount("forest");
    expect(await key(input, "Escape")).toBe(true);
    expect(onEscape).not.toHaveBeenCalled();
    expect(input.value).toBe("");
    expect(store.getState()).toMatchObject({
      state: { ...filters, words: "" }, projectId: "project-a", chipOrder: ["model:model", "rating:liked"], open: true,
    });
    expect(await key(input, "Escape")).toBe(true);
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(onOuterKey).not.toHaveBeenCalled();
  });

  it("runs the pending search immediately on Enter and ignores composing Enter", async () => {
    const { store, input, onOuterKey } = await mount("");
    const search = vi.spyOn(store.getState(), "search");
    const request = vi.spyOn(art, "works").mockResolvedValue({
      works: [], next: null, facets: { total: 0, model: [], operation: [], project: [], favorite: [], disliked: [] },
    });
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "fox");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(store.getState().state.words).toBe("fox");
    expect(await key(input, "Enter", true)).toBe(false);
    expect(search).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(onOuterKey).toHaveBeenCalledTimes(1);
    expect(await key(input, "Enter")).toBe(true);
    expect(search).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      q: "fox", project: "project-a", model: ["model"], operation: ["refine"], favorite: true,
    }), false);
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(request).toHaveBeenCalledTimes(1);
    expect(onOuterKey).toHaveBeenCalledTimes(1);
  });

  it("only intercepts ArrowDown or an empty Escape when a container handler is present", async () => {
    const { input, onDown, onOuterKey } = await mount("");
    expect(await key(input, "ArrowDown")).toBe(true);
    expect(onDown).toHaveBeenCalledTimes(1);
    expect(onOuterKey).not.toHaveBeenCalled();
    expect(await key(input, "ArrowUp")).toBe(false);
    expect(onOuterKey).toHaveBeenCalledTimes(1);
  });

  it("lets ArrowDown and a blank Escape bubble without handlers", async () => {
    const { input, onOuterKey } = await mount("", false);
    expect(await key(input, "ArrowDown")).toBe(false);
    expect(await key(input, "Escape")).toBe(false);
    expect(onOuterKey).toHaveBeenCalledTimes(2);
  });
});
