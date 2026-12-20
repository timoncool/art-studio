import { createInstance } from "i18next";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULTS } from "../src/components/create/search/worksQuery";
import LibraryScoreRange from "../src/components/library/LibraryScoreRange";
import { libraryQuery, useLibrarySearch } from "../src/components/library/librarySearch";
import { activeScore, moveBound, scorePatch } from "../src/components/library/scoreRange";
import { art } from "../src/lib/art";
import en from "../src/locales/en.json";

afterEach(() => {
  useLibrarySearch.setState(useLibrarySearch.getInitialState());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps an explicit zero, prevents crossing and replaces rather than intersects the previous scale", () => {
  expect(moveBound([12, 61], 0, 85)).toEqual([61, 61]);
  expect(moveBound([12, 61], 1, -1)).toEqual([12, 12]);
  const state = { ...DEFAULTS, ...scorePatch("quality_score", [10, 90]), ...scorePatch("visual_score", [0, 0]) };
  expect(activeScore(state)).toBe("visual_score");
  expect(libraryQuery(state, null)).toMatchObject({ min_visual_score: 0, max_visual_score: 0 });
  expect(libraryQuery(state, null)).not.toHaveProperty("max_quality");
  const reset = { ...state, ...scorePatch("visual_score") };
  expect(activeScore(reset)).toBeUndefined();
  expect(libraryQuery(reset, null)).not.toHaveProperty("min_visual_score");
  const technical = libraryQuery({ ...DEFAULTS, ...scorePatch("score", [0, 65]) }, null);
  expect(technical).toMatchObject({ min_technical_score: 0, max_technical_score: 65 });
  expect(technical).not.toHaveProperty("min_score");
});

it("links both thumbs to the editable fields, preserving ordering and other filters", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(art, "works").mockResolvedValue({ works: [], next: null });
  useLibrarySearch.setState({ state: { ...DEFAULTS, sort: "detail", artifact: "blurry" } });
  const i18n = createInstance();
  await i18n.init({ resources: { en: { translation: en } }, lng: "en" });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<I18nextProvider i18n={i18n}><LibraryScoreRange /></I18nextProvider>));
    const handles = host.querySelectorAll<HTMLButtonElement>('[role="slider"]');
    expect(handles.length).toBe(2);
    expect(host.querySelector("select")?.value).toBe("quality_score");
    await act(async () => { handles[0].dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", bubbles: true })); });
    const inputs = host.querySelectorAll<HTMLInputElement>('input[type="number"]');
    expect(inputs[0].value).toBe("10");
    await act(async () => { inputs[1].focus(); inputs[1].value = "85"; inputs[1].blur(); });
    expect(handles[0].getAttribute("aria-valuemax")).toBe("85");
    expect(handles[1].getAttribute("aria-valuemin")).toBe("10");
    expect(useLibrarySearch.getState().state).toMatchObject({ minQuality: 10, maxQuality: 85, sort: "detail", artifact: "blurry" });
    await act(async () => { host.querySelector<HTMLButtonElement>(".lb-act")!.click(); });
    expect(activeScore(useLibrarySearch.getState().state)).toBeUndefined();
    expect(useLibrarySearch.getState().state.sort).toBe("detail");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
