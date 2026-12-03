import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FeedFiltersMenu from "../src/components/create/search/FeedFiltersMenu";
import { createWorksSearch } from "../src/components/create/search/searchStore";
import en from "../src/locales/en.json";

let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  document.documentElement.style.zoom = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(selected: string[] = []) {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const store = createWorksSearch({ alwaysOpen: true });
  const change = vi.fn<ReturnType<typeof store.getState>["setFilters"]>((patch) => {
    store.setState({ state: { ...store.getState().state, ...patch } });
  });
  store.setState({
    state: { ...store.getState().state, models: selected },
    facets: {
      total: 6, model: [{ value: "new", count: 6 }, { value: "unavailable", count: 0 }], operation: [{ value: "create", count: 6 }],
      project: [], favorite: [], disliked: [],
    },
    setFilters: change,
  });
  const outerKey = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n },
    createElement("div", { onKeyDown: outerKey }, createElement(FeedFiltersMenu, {
      store, projectName: null, modelName: (id) => id, operationName: (id) => id,
    })))));
  const trigger = host.querySelector<HTMLButtonElement>("button")!;
  return { trigger, change, outerKey };
}

const menu = () => document.querySelector<HTMLDivElement>(".cr-context[role=menu]");
const button = (label: string) => [...menu()!.querySelectorAll<HTMLButtonElement>("button")]
  .find((item) => item.querySelector("span")?.textContent === label)!;
const click = (target: HTMLElement) => act(async () => target.click());
async function key(target: Element, name: string) {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
  await act(async () => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

describe("Create feed filters menu", () => {
  it("opens with native activation and returns focus after Escape", async () => {
    const { trigger, outerKey } = await mount();
    const any = en.create.search.rating.any;
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.textContent).toBe(en.create.search.filters);
    trigger.focus();
    expect(await key(trigger, "Enter")).toBe(false);
    expect(outerKey).not.toHaveBeenCalled();
    // Happy DOM does not generate a button click from a synthetic keydown.
    await click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-controls")).toBe(menu()?.id);
    expect(host.contains(menu())).toBe(false);
    expect(document.activeElement).toBe(button(any));
    expect(await key(button(any), "Escape")).toBe(true);
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("wraps arrows, skips disabled entries and lets Space select without closing", async () => {
    const { trigger, change, outerKey } = await mount();
    await key(trigger, "ArrowDown");
    const any = button(en.create.search.rating.any);
    const newest = button("new");
    const operation = button("create");
    const last = button(en.create.search.when.month);
    expect(document.activeElement).toBe(any);
    await key(any, "ArrowUp");
    expect(document.activeElement).toBe(last);
    await key(last, "ArrowDown");
    expect(document.activeElement).toBe(any);
    await act(async () => newest.focus());
    await key(newest, "ArrowDown");
    expect(document.activeElement).toBe(operation);
    expect(await key(operation, " ")).toBe(false);
    expect(outerKey).not.toHaveBeenCalled();
    await click(operation);
    expect(change).toHaveBeenCalledExactlyOnceWith({ operations: ["create"] });
    expect(menu()).not.toBeNull();
    expect(trigger.textContent).toBe(`${en.create.search.filters} (1)`);
  });

  it("repairs focus to the next item after removing an unavailable selection and closes on an outside click", async () => {
    const { trigger, change } = await mount(["old"]);
    await click(trigger);
    const old = button("old");
    await act(async () => old.focus());
    await click(old);
    expect(change).toHaveBeenCalledExactlyOnceWith({ models: [] });
    await vi.waitFor(() => expect(document.activeElement).toBe(button("create")));
    expect(trigger.textContent).toBe(en.create.search.filters);
    await click(document.body);
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("clamps to a narrow zoomed window and places the menu above a bottom trigger", async () => {
    const { trigger } = await mount();
    vi.stubGlobal("innerWidth", 375);
    vi.stubGlobal("innerHeight", 650);
    document.documentElement.style.zoom = "1.25";
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(310, 600, 60, 30));
    vi.spyOn(HTMLDivElement.prototype, "scrollHeight", "get").mockReturnValue(600);
    await click(trigger);
    expect(menu()?.style.left).toBe("32px");
    expect(menu()?.style.width).toBe("260px");
    expect(menu()?.style.top).toBe("auto");
    expect(menu()?.style.bottom).toBe("44px");
    expect(menu()?.style.maxHeight).toBe("312px");
  });
});
