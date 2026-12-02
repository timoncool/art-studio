import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchFeedback, SearchMore } from "../src/components/create/search/SearchResults";
import { createWorksSearch } from "../src/components/create/search/searchStore";
import { DEFAULTS } from "../src/components/create/search/worksQuery";
import type { WorkSummary } from "../src/lib/art";
import en from "../src/locales/en.json";

let host: HTMLDivElement;
let root: Root;

function work(n: number): WorkSummary {
  return { n, id: String(n), created_at: n, width: 64, height: 64, prompt: "forest",
    operation: "create", model: "model", seed: n, parent: null, task: null, project: null,
    purpose: null, favorite: false, disliked: false };
}

async function mount() {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const store = createWorksSearch({ alwaysOpen: false });
  const onAdded = vi.fn();
  act(() => root.render(createElement(I18nextProvider, { i18n },
    createElement("div", null,
      createElement(SearchFeedback, { store, projectName: null, modelName: (id) => id }),
      createElement(SearchMore, { store, onAdded })))));
  return { store, onAdded };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("work search feedback", () => {
  it("delays the loading status and removes it when results arrive", async () => {
    const { store } = await mount();
    vi.useFakeTimers();
    act(() => store.setState({ phase: "loading" }));
    act(() => { vi.advanceTimersByTime(299); });
    expect(host.querySelector('[role="status"]')).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Searching…");
    act(() => store.setState({ phase: "ready", facets: { total: 1200, model: [], operation: [], project: [], favorite: [], disliked: [] } }));
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Found 1,200");
  });

  it("retries a failed page once and reports the first new work only after it arrives", async () => {
    const { store, onAdded } = await mount();
    const more = vi.fn(async () => {
      store.setState({ phase: "ready", next: null, error: null, found: [work(3), work(2), work(1)] });
    });
    act(() => store.setState({ phase: "failed", next: 3, found: [work(3)],
      error: { kind: "moreFailed", code: "lost", detail: "internal detail" }, more }));
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(host.textContent).not.toContain("internal detail");
    await act(async () => host.querySelector("button")?.click());
    expect(more).toHaveBeenCalledOnce();
    expect(onAdded).toHaveBeenCalledExactlyOnceWith("2");
  });

  it("does not focus a result from a different query while a page is loading", async () => {
    const { store, onAdded } = await mount();
    let finish: () => void = () => undefined;
    const more = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    act(() => store.setState({ phase: "ready", next: 3, found: [work(3)], more }));
    act(() => {
      const button = host.querySelector("button");
      button?.click();
      button?.click();
    });
    await act(async () => {
      store.setState({ phase: "ready", next: null, found: [work(1)], state: { ...DEFAULTS, words: "new query" } });
      finish();
    });
    expect(more).toHaveBeenCalledOnce();
    expect(onAdded).not.toHaveBeenCalled();
  });
});
