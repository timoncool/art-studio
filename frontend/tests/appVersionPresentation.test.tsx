import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";
import AboutBlocks from "../src/components/shell/AboutBlocks";
import { useStore } from "../src/store";
import TopBar from "../src/components/shell/TopBar";
import en from "../src/locales/en.json";

vi.mock("../src/components/WhatsNew", () => ({ default: () => null }));

let root: Root | undefined;
let host: HTMLDivElement | undefined;

async function renderVersion(appVersion: string | undefined) {
  // Vitest supplies the binding that Vite normally defines from tauri.conf.json.
  vi.stubGlobal("__APP_VERSION__", appVersion);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1440, 56));
  vi.stubGlobal("fetch", async (input: string) => {
    const path = new URL(input, "http://x.test").pathname;
    if (path === "/setup/status") return Response.json({ gpu: null });
    if (path === "/journal") return Response.json([]);
    throw new Error(`Unexpected request: ${path}`);
  });

  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t" });
  const container = document.createElement("div");
  host = container;
  document.body.append(container);
  const mounted = createRoot(container);
  root = mounted;
  await act(async () => mounted.render(
    createElement(I18nextProvider, { i18n }, createElement(TopBar), createElement(AboutBlocks)),
  ));

  const frame = container.querySelector('header[data-header-level="full"]');
  const about = container.querySelector("#about-studio");
  if (!frame || !about) throw new Error("Expected the full Frame header and the About studio heading");
  return { frame, about };
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the live phase, counter slots and ETA column mounted through batch changes and background loading", async () => {
  const { frame } = await renderVersion("1.0.0");
  const before = useStore.getState();
  const update = (index: number, step: number, left: string | null) => act(() => {
    const said = `Creating · Batch ${index}/12 × 4`;
    useStore.getState().setLive({ said, text: `${said} · step ${step} of 16`, left, pct: 12 });
  });
  try {
    update(9, 9, null);
    const button = frame.querySelector(".header-status")!;
    const phase = button.querySelector(".header-phase");
    const counters = [...button.querySelectorAll(".header-counter")];
    const timer = button.querySelector('[role="timer"]');
    expect(button.classList.contains("tabnum")).toBe(true);
    expect(counters.map(element => element.textContent)).toEqual(["9", "12", "4", "9", "16"]);
    expect(timer?.textContent).toBe("");
    expect(button.querySelector(".animate-spin")).toBeNull();
    act(() => useStore.getState().setProgress("download", "loading", 5));
    update(9, 10, "~15 s left");
    expect(button.querySelector(".header-phase")).toBe(phase);
    expect(button.querySelector('[role="timer"]')).toBe(timer);
    expect(timer?.textContent).toBe("~15 s left");
    expect(timer?.getAttribute("aria-live")).toBe("off");
    expect(button.getAttribute("aria-label")).toContain("step 10 of 16 · ~15 s left");
    expect(counters[3].textContent).toBe("10");
    update(10, 0, null);
    expect(counters[0].textContent).toBe("10");
    expect(counters[3].textContent).toBe("0");
    expect(button.querySelector('[role="timer"]')).toBe(timer);
    expect(timer?.textContent).toBe("");
    expect(frame.querySelector('[role="status"]')?.textContent).toBe("Creating · Batch 10/12 × 4");
  } finally {
    act(() => useStore.setState({ live: before.live, progress: before.progress }));
  }
});

it("keeps the transparent header mark in place across app and live system theme changes", async () => {
  const { applyTheme, THEME_EVENT } = await import("../src/lib/theme");
  const previous = document.documentElement.dataset.theme;
  const system = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal("matchMedia", () => system);
  const theme = (value: "dark" | "light" | "system") => act(() => {
    applyTheme(value);
    window.dispatchEvent(new Event(THEME_EVENT));
  });
  try {
    applyTheme("dark");
    const { frame } = await renderVersion("1.0.0");
    const logo = frame.querySelector("img")!;
    expect([logo.width, logo.height, logo.alt]).toEqual([40, 40, en.app.name]);
    expect(logo.getAttribute("src")).toBe("/art-logo-dark.png");
    theme("system");
    expect(logo.getAttribute("src")).toBe("/art-logo-light.png");
    system.matches = false;
    act(() => { system.dispatchEvent(new Event("change")); });
    expect(logo.getAttribute("src")).toBe("/art-logo-dark.png");
    theme("light");
    expect(logo.getAttribute("src")).toBe("/art-logo-light.png");
    expect(frame.querySelector("img")).toBe(logo);
  } finally {
    if (previous === undefined) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = previous;
  }
});

it("shows the same release version from app metadata in the Frame and About", async () => {
  const { frame, about } = await renderVersion("1.0.0");
  const frameVersion = frame.querySelector(`[title="${en.app.name} v1.0.0"]`)?.textContent;
  expect(frameVersion).toBe("v1.0.0");
  expect(about.querySelector("span")?.textContent).toBe(frameVersion);
});

it("does not show a fake 1.0.0 in the Frame or About when app metadata has no version", async () => {
  const { frame, about } = await renderVersion(undefined);
  expect(frame.textContent).not.toContain("1.0.0");
  expect(about.textContent).not.toContain("1.0.0");
});
