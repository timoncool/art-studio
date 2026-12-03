import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";
import AboutBlocks from "../src/components/shell/AboutBlocks";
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
