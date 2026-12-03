import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LibrarySearchHelp from "../src/components/library/LibrarySearchHelp";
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
});
