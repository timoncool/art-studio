import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchChips } from "../src/components/create/search/SearchChips";
import { createWorksSearch } from "../src/components/create/search/searchStore";
import { DEFAULTS, type SearchState } from "../src/components/create/search/worksQuery";
import en from "../src/locales/en.json";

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

async function mount(patch: Partial<Extract<SearchState, { sort: "recent" }>>) {
  const store = createWorksSearch({ alwaysOpen: false });
  store.setState({ state: { ...DEFAULTS, words: "red lake", ...patch } });
  const translations = createInstance();
  await translations.init({ lng: "en", resources: { en: { translation: en } } });
  const onCleared = vi.fn();
  act(() => root.render(createElement(I18nextProvider, { i18n: translations },
    createElement(SearchChips, { store, onCleared, modelName: (id) => `Model ${id}` }))));
  return { store, onCleared };
}

function button(name: string): HTMLButtonElement {
  const match = Array.from(host.querySelectorAll("button"))
    .find((node) => (node.getAttribute("aria-label") ?? node.textContent) === name);
  if (!match) throw new Error(`Missing button: ${name}`);
  return match;
}

describe("applied work filters", () => {
  it("leaves default filters and the words out of the chip list", async () => {
    await mount({});
    expect(host.querySelector("[role=group]")).toBeNull();
  });

  it("removes a single facet, leaves the words and focuses the next chip", async () => {
    const { store, onCleared } = await mount({ models: ["A"], operations: ["future-op"] });
    const next = button("Remove filter Unknown action (future-op)");
    act(() => button("Remove filter Model A").click());
    expect(store.getState().state).toMatchObject({ words: "red lake", models: [], operations: ["future-op"] });
    expect(document.activeElement).toBe(next);
    expect(onCleared).not.toHaveBeenCalled();
    act(() => next.click());
    expect(host.querySelector("[role=group]")).toBeNull();
    expect(onCleared).toHaveBeenCalledOnce();
  });

  it("clears every facet without clearing the words and hands focus back", async () => {
    const { store, onCleared } = await mount({ rating: "liked", models: ["A"], when: "week", scope: "all" });
    act(() => button("Reset filters").click());
    expect(store.getState().state).toEqual({ ...DEFAULTS, words: "red lake" });
    expect(onCleared).toHaveBeenCalledOnce();
  });
});
