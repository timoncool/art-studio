import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LibrarySearchHelp from "../src/components/library/LibrarySearchHelp";
import LibraryScreen from "../src/components/library/LibraryScreen";
import { useLibrarySearch } from "../src/components/library/librarySearch";
import { art, ArtError } from "../src/lib/art";
import en from "../src/locales/en.json";

let root: Root;
let host: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t" });
  await act(async () => root.render(createElement(I18nextProvider, { i18n },
    createElement("input", { type: "search", "aria-label": "Find a work" }),
    createElement(LibrarySearchHelp),
  )));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const trigger = () => host.querySelector<HTMLButtonElement>("button")!;

function keyboardActivate(button: HTMLButtonElement) {
  button.focus();
  // Native keyboard activation triggers a click without a pointer click count.
  act(() => button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })));
}

function press(target: HTMLElement, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => target.dispatchEvent(event));
  return event;
}

describe("Library search help", () => {
  it("links the disclosure to its examples and returns focus on Escape", () => {
    const button = trigger();
    const panel = document.getElementById(button.getAttribute("aria-controls")!)!;
    expect(button.getAttribute("aria-label")).toBe(en.library.searchHelp.label);
    expect(button.tabIndex).toBe(0);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(panel.hidden).toBe(true);
    expect(panel.getAttribute("aria-labelledby")).toBe(button.id);

    keyboardActivate(button);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hidden).toBe(false);
    const examples = [...panel.querySelectorAll("li")];
    expect(examples).toHaveLength(5);
    expect(examples.map((row) => [...row.querySelectorAll("code")].map((code) => code.textContent))).toEqual([
      [en.library.searchHelp.expressionExample], ["from:2026-01-01", "7d"], ["seed:0"], ["steps:20-32", "sampler:euler", "cfg:7.5"], ["size:16:9"],
    ]);

    panel.focus();
    expect(document.activeElement).toBe(panel);
    expect(press(panel, "Escape").defaultPrevented).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(press(button, "Escape").defaultPrevented).toBe(false);
  });

  it("leaves F1, ? and key handling outside the disclosure with the surrounding screen", () => {
    const button = trigger();
    const search = host.querySelector<HTMLInputElement>("input[type=search]")!;
    const observer = vi.fn();
    host.addEventListener("keydown", observer);
    keyboardActivate(button);
    expect(press(button, "F1").defaultPrevented).toBe(false);
    expect(press(button, "?").defaultPrevented).toBe(false);
    search.focus();
    expect(press(search, "Escape").defaultPrevented).toBe(false);
    expect(press(search, "?").defaultPrevented).toBe(false);
    expect(observer.mock.calls.map(([event]) => event.key)).toEqual(["F1", "?", "Escape", "?"]);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(search);
  });

  it("helps recover from a refused expression without moving focus to another gallery section", async () => {
    useLibrarySearch.setState(useLibrarySearch.getInitialState());
    const read = vi.spyOn(art, "works").mockResolvedValue({
      works: [], next: null,
      facets: { total: 0, model: [], operation: [], project: [], favorite: [], disliked: [] },
    });
    const i18n = createInstance();
    await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t" });
    await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(LibraryScreen))));

    const search = host.querySelector<HTMLInputElement>('[role="searchbox"]')!;
    const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${en.library.searchHelp.label}"]`)!;
    const panel = document.getElementById(button.getAttribute("aria-controls")!)!;
    read.mockRejectedValueOnce(new ArtError("works_expression_invalid", "", {},
      { reason: "expected_term", start_utf16: 5, end_utf16: 6 }, 400));
    search.focus();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "light|");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { press(search, "Enter"); });
    expect(search.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(search.getAttribute("aria-describedby")!)?.textContent)
      .toContain(en.library.searchExpressionInvalid);

    keyboardActivate(button);
    const examples = [...panel.querySelectorAll("li")].map((row) =>
      [...row.querySelectorAll("code")].map((code) => code.textContent));
    const [[expression], [from], [seed], settings, [size]] = examples;
    panel.focus();
    const focused = vi.fn((event: FocusEvent) => event.target);
    host.addEventListener("focusin", focused);
    expect(press(panel, "Escape").defaultPrevented).toBe(true);
    host.removeEventListener("focusin", focused);
    expect(focused.mock.results.map(({ value }) => value)).toEqual([button]);
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(search.value).toBe("light|");
    expect(search.getAttribute("aria-invalid")).toBe("true");

    search.focus();
    await act(async () => { press(search, "Escape"); });
    expect(search.value).toBe("");
    expect(search.hasAttribute("aria-invalid")).toBe(false);
    expect(document.activeElement).toBe(search);
    await act(async () => { press(search, "Enter"); });
    expect(read).toHaveBeenLastCalledWith({ facets: true, limit: 60 }, false);

    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search,
        [expression, from, seed, ...settings, size].join(" "));
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { press(search, "Enter"); });
    expect(read).toHaveBeenLastCalledWith({
      q: expression, syntax: "expression", since: new Date(2026, 0, 1).getTime() / 1000,
      seed: "0", steps: "20-32", sampler: "euler", cfg: "7.5", size: "16:9", facets: true, limit: 60,
    }, false);
  });
});
