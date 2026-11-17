import { createElement, act, lazy, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";
import LazyPart, { LOADING_QUIET_MS, PART_FAILED } from "../src/components/LazyPart";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const render = async (child: ComponentType, props: { floating?: boolean; onClose?: () => void; onReload?: () => void }) => {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(LazyPart, { ...props, children: createElement(child) }))));
};

describe("a part of the window loaded on demand", () => {
  it("shows nothing for the first second, then says it is loading, then shows the part", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let done: (value: { default: ComponentType }) => void = () => {};
    const Part = lazy(() => new Promise<{ default: ComponentType }>((resolve) => { done = resolve; }));
    await render(Part, {});
    expect(document.querySelector('[role="status"]')).toBeNull();
    act(() => { vi.advanceTimersByTime(LOADING_QUIET_MS - 1); });
    expect(document.querySelector('[role="status"]')).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Loading this part of the window…");
    await act(async () => done({ default: () => createElement("p", { id: "part" }, "x") }));
    expect(document.getElementById("part")).not.toBeNull();
    expect(document.querySelector('[role="status"]')).toBeNull();
  });

  it("a part that arrives within the second never shows the loading line", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let done: (value: { default: ComponentType }) => void = () => {};
    const Part = lazy(() => new Promise<{ default: ComponentType }>((resolve) => { done = resolve; }));
    await render(Part, {});
    act(() => { vi.advanceTimersByTime(LOADING_QUIET_MS / 2); });
    await act(async () => done({ default: () => createElement("p", { id: "part" }, "x") }));
    act(() => { vi.advanceTimersByTime(LOADING_QUIET_MS); });
    expect(document.getElementById("part")).not.toBeNull();
    expect(document.querySelector('[role="status"]')).toBeNull();
  });

  it("names a file that cannot be loaded, with its code, and reloads the window on the button", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onReload = vi.fn();
    const Part = lazy(() => Promise.reject(new Error("Failed to fetch dynamically imported module")));
    await render(Part, { onReload });
    const alert = document.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("This part of the window could not be loaded");
    expect(alert?.textContent).toContain(`(${PART_FAILED})`);
    expect(alert?.textContent).toContain("Failed to fetch dynamically imported module");
    const reload = [...alert!.querySelectorAll("button")].find((button) => button.textContent === "Reload the window");
    await act(async () => { reload?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalled();
  });

  it("a floating part offers to close the message", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onClose = vi.fn();
    const Part = lazy(() => Promise.reject(new Error("gone")));
    await render(Part, { floating: true, onClose });
    const close = document.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
    await act(async () => { close?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
