import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";

vi.stubGlobal("fetch", () => new Promise(() => {}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = "art-studio:layouts";
const BROKEN = '{"custom": [{"id": "a", "name": "Wide"';

async function fresh() {
  vi.resetModules();
  return import("../src/lib/layouts");
}

let root: Root | undefined;
let said: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  localStorage.clear();
  said = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  said.mockRestore();
  localStorage.clear();
});

describe("saved layouts that cannot be read", () => {
  it("are never written over by a switch, a save or a delete", async () => {
    localStorage.setItem(KEY, BROKEN);
    const { useLayouts, BUILT_IN_ID } = await fresh();
    expect(useLayouts.getState().unreadable).toBe(BROKEN);
    const { saveAs, apply, remove } = useLayouts.getState();
    saveAs("Tall");
    const tall = useLayouts.getState().kept.custom[0];
    expect(tall.name).toBe("Tall");
    apply(BUILT_IN_ID);
    remove(tall.id);
    expect(localStorage.getItem(KEY)).toBe(BROKEN);
  });

  it("are put aside, not lost, when the person starts over, and saving works again after", async () => {
    localStorage.setItem(KEY, BROKEN);
    const { useLayouts, UNREADABLE_KEY, parseKept } = await fresh();
    useLayouts.getState().saveAs("Tall");
    useLayouts.getState().startOver();
    const aside = Object.keys(localStorage).filter((key) => key.startsWith(`${UNREADABLE_KEY}.`));
    expect(aside).toHaveLength(1);
    expect(localStorage.getItem(aside[0])).toBe(BROKEN);
    expect(useLayouts.getState().unreadable).toBeNull();
    expect(parseKept(localStorage.getItem(KEY)!).custom.map((layout) => layout.name)).toEqual(["Tall"]);
  });

  it("are left in place when they cannot be put aside", async () => {
    localStorage.setItem(KEY, BROKEN);
    const { useLayouts } = await fresh();
    const refuse = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
    useLayouts.getState().startOver();
    refuse.mockRestore();
    expect(useLayouts.getState().unreadable).toBe(BROKEN);
    expect(useLayouts.getState().notKept).toBe(true);
    expect(localStorage.getItem(KEY)).toBe(BROKEN);
  });

  it("are shown in the window with what to do, and the way out is one click", async () => {
    localStorage.setItem(KEY, BROKEN);
    const { useLayouts } = await fresh();
    const { default: LayoutMenu } = await import("../src/components/shell/LayoutMenu");
    const { useStore } = await import("../src/store");
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const i18n = createInstance();
    await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
    await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(LayoutMenu, { words: true }))));
    const button = document.querySelector<HTMLButtonElement>("button[aria-haspopup]")!;
    expect(button.getAttribute("aria-label")).toContain("The saved layouts could not be read.");
    expect(button.getAttribute("aria-label")).toContain("(layouts.unreadable)");
    expect(document.querySelector("[data-layout-trouble]")).not.toBeNull();
    expect(useStore.getState().activities.some((line) => line.kind === "error" && line.text.startsWith("The saved layouts could not be read."))).toBe(true);
    await act(async () => button.click());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Start over with the layouts");
    const startOver = Array.from(document.querySelectorAll("button")).find((one) => one.textContent === "Start over with the layouts")!;
    await act(async () => startOver.click());
    expect(useLayouts.getState().unreadable).toBeNull();
    expect(document.querySelector("[data-layout-trouble]")).toBeNull();
  });

  it("writes its journal line once, not again when the language changes", async () => {
    localStorage.setItem(KEY, BROKEN);
    await fresh();
    const { default: LayoutMenu } = await import("../src/components/shell/LayoutMenu");
    const { useStore } = await import("../src/store");
    const { default: ru } = await import("../src/locales/ru.json");
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const i18n = createInstance();
    await i18n.init({ resources: { en: { t: en }, ru: { t: ru } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
    await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(LayoutMenu, { words: true }))));
    const lines = () => useStore.getState().activities.filter((line) => line.kind === "error" && line.text.includes("(layouts.unreadable)")).length;
    expect(lines()).toBe(1);
    await act(async () => { await i18n.changeLanguage("ru"); });
    expect(document.querySelector<HTMLButtonElement>("button[aria-haspopup]")!.getAttribute("aria-label")).toContain(ru.frame.layout.unreadable);
    expect(lines()).toBe(1);
  });

  it("says so in the window when the storage refuses a write", async () => {
    const { useLayouts } = await fresh();
    const refuse = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
    useLayouts.getState().saveAs("Tall");
    refuse.mockRestore();
    expect(useLayouts.getState().notKept).toBe(true);
    useLayouts.getState().saveAs("Wide");
    expect(useLayouts.getState().notKept).toBe(false);
  });

  it("says a refused write with its code and saves again by one click", async () => {
    const { useLayouts } = await fresh();
    const { default: LayoutMenu } = await import("../src/components/shell/LayoutMenu");
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const i18n = createInstance();
    await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
    const refuse = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
    useLayouts.getState().saveAs("Tall");
    refuse.mockRestore();
    await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(LayoutMenu, { words: true }))));
    await act(async () => document.querySelector<HTMLButtonElement>("button[aria-haspopup]")!.click());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("(layouts.not_kept)");
    const again = Array.from(document.querySelectorAll("button")).find((one) => one.textContent === "Try saving again")!;
    await act(async () => again.click());
    expect(useLayouts.getState().notKept).toBe(false);
    expect(JSON.parse(localStorage.getItem(KEY)!).custom.map((layout: { name: string }) => layout.name)).toContain("Tall");
    expect(document.querySelector("[data-layout-trouble]")).toBeNull();
  });
});
