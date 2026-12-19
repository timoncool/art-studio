import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchFilterGroups } from "../src/components/create/search/FiltersMenu";
import { createWorksSearch } from "../src/components/create/search/searchStore";

const labels = {
  group: { rating: "Rating", model: "Model", operation: "Operation", when: "When", project: "Project" },
  rating: { any: "Any", liked: "Liked", disliked: "Disliked" },
  when: { all: "Any time", today: "Today", week: "Seven days", month: "Thirty days" },
  more: "Show {{formatted}} more", less: "Show less", thisProject: "Project {{name}}", allWorks: "All works",
};

const facets = {
  total: 1250, favorite: [{ value: true, count: 1200 }], disliked: [],
  model: Array.from({ length: 10 }, (_, n) => ({ value: `m${n}`, count: 1200 - n })),
  operation: [{ value: "create", count: 1250 }, { value: "edit", count: 0 }],
  project: [{ value: "project-a", count: 1250 }],
};
let host: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  vi.unstubAllGlobals();
});

async function mount({ hasFacets = true, projectName = "Alpha", selected = ["old"] as string[] }:
  { hasFacets?: boolean; projectName?: string | null; selected?: string[] } = {}) {
  const i18n = createInstance();
  await i18n.init({
    lng: "en-US", resources: { "en-US": { translation: { create: { search: labels }, libraryReview: { favorite: "Best", trash: "Trash" } } } },
  });
  const store = createWorksSearch({ alwaysOpen: true });
  const calls = vi.fn<ReturnType<typeof store.getState>["setFilters"]>();
  store.setState({
    state: { ...store.getState().state, models: selected },
    facets: hasFacets ? facets : null,
    setFilters: (patch) => {
      calls(patch);
      store.setState({ state: { ...store.getState().state, ...patch } });
    },
  });
  const props = { store, projectName, modelName: (id: string) => `Model ${id}`, operationName: (id: string) => `Operation ${id}` };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n },
    createElement("div", null,
      createElement("aside", null, createElement(SearchFilterGroups, { ...props, mode: "sidebar" })),
      createElement("div", { role: "menu" }, createElement(SearchFilterGroups, { ...props, mode: "menu" }))))));
  return { store, calls };
}

const text = (element: Element) => element.textContent?.trim();
const groupText = (scope: string, selector: string) => [...host.querySelectorAll(`${scope} ${selector}`)].map(text);
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[role="menu"] button')]
  .find((item) => item.querySelector("span")?.textContent === label || item.textContent === label);
const field = (value: string) => host.querySelector<HTMLInputElement>(`aside input[value="${value}"]`)!;
const click = (element?: HTMLElement) => act(async () => { element!.click(); });

describe("work search filter groups", () => {
  it("shows the same options and localized counts in the menu and sidebar", async () => {
    await mount();
    expect(groupText("aside", "legend")).toEqual(Object.values(labels.group));
    expect(groupText('[role="menu"]', ".cr-menu-group")).toEqual(Object.values(labels.group));
    expect(groupText("aside", "label")).toEqual(groupText('[role="menu"]', "[aria-checked]"));
    expect(groupText("aside", "small")).toContain("1,250");
    expect(groupText("aside", "small")).toContain("1,200");
    expect(field("any").checked).toBe(true);
    expect(field("all").checked).toBe(true);
    expect(field("project").checked).toBe(true);
    expect(new Set([...host.querySelectorAll("aside fieldset")].map((field) => field.querySelector("input")!.name)).size)
      .toBe(5);
    expect(host.querySelectorAll('[role="menu"] button:not([tabindex="-1"])')).toHaveLength(0);
    expect(button("Best")?.getAttribute("role")).toBe("menuitemradio");
    expect(button("Operation edit")?.getAttribute("role")).toBe("menuitemcheckbox");
  });

  it("allows removing a selected zero but disables deselected zero model or operation options", async () => {
    const { store, calls } = await mount();
    const old = button("Model old")!;
    expect(old.querySelector("small")?.textContent).toBe("0");
    expect(old.getAttribute("aria-checked")).toBe("true");
    expect(old.getAttribute("aria-disabled")).toBeNull();
    expect(field("old").checked).toBe(true);
    expect(field("old").disabled).toBe(false);

    const edit = button("Operation edit")!;
    expect(edit.getAttribute("aria-disabled")).toBe("true");
    expect(field("edit").disabled).toBe(true);
    await click(edit);
    expect(calls).not.toHaveBeenCalled();
    await click(old);
    expect(calls).toHaveBeenCalledExactlyOnceWith({ models: [] });
    expect(store.getState().state.models).toEqual([]);
  });

  it("does not invent counts before facets arrive and keeps ratings and scope selectable", async () => {
    const { calls } = await mount({ hasFacets: false, projectName: null });
    expect(host.querySelectorAll("small")).toHaveLength(0);
    expect(groupText("aside", "legend")).toEqual(["Rating", "Model", "Operation", "When"]);
    expect(button("Project Alpha")).toBeUndefined();
    await click(field("liked"));
    await click(button("Trash"));
    await click(field("today"));
    expect(calls.mock.calls).toEqual([[{ rating: "liked" }], [{ rating: "disliked" }], [{ when: "today" }]]);
  });

  it("keeps selected models visible beyond eight and expands only the remaining choices", async () => {
    await mount({ selected: ["m9", "old"] });
    expect(button("Model m9")?.getAttribute("aria-checked")).toBe("true");
    expect(button("Model old")?.getAttribute("aria-checked")).toBe("true");
    expect(button("Model m8")).toBeUndefined();
    const expand = button("Show 1 more");
    expect(expand?.getAttribute("aria-expanded")).toBe("false");
    await click(expand);
    expect(button("Model m8")).toBeTruthy();
    expect(button("Show less")?.getAttribute("aria-expanded")).toBe("true");
    await click(button("Show less"));
    expect(button("Model m8")).toBeUndefined();
    expect(button("Model m9")).toBeTruthy();
    expect(button("Model old")).toBeTruthy();
  });

  it("keeps rating alternatives enabled after choosing a rating and shows only supported counts", async () => {
    const { calls } = await mount();
    expect(button("Trash")?.querySelector("small")?.textContent).toBe("0");
    await click(button("Trash"));
    expect(field("disliked").checked).toBe(true);
    expect(button("Best")?.querySelector("small")).toBeNull();
    expect(button("Any")?.querySelector("small")).toBeNull();
    expect(field("liked").disabled).toBe(false);
    await click(button("Best"));
    expect(calls.mock.calls).toEqual([[{ rating: "disliked" }], [{ rating: "liked" }]]);
  });
});
