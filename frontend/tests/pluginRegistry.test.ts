import { createInstance } from "i18next";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PluginsScreen from "../src/components/plugins/PluginsScreen";
import { BASE } from "../src/lib/api";
import en from "../src/locales/en.json";
import ru from "../src/locales/ru.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const api = vi.fn<typeof fetch>();
const plugin = (name: string, enabled: boolean, blocked = false) => ({
  manifest: { id: name.toLowerCase(), name, version: "0.1.0" }, enabled, blocked,
});

function response(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function deferredResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

async function mount(strict = false, lng = "en") {
  const i18n = createInstance();
  await i18n.init({
    lng,
    resources: { en: { translation: en }, ru: { translation: ru } },
  });
  const panel = createElement(I18nextProvider, { i18n, children: createElement(PluginsScreen) });
  await act(async () => root.render(strict ? createElement(StrictMode, null, panel) : panel));
}

beforeEach(() => {
  api.mockReset();
  vi.stubGlobal("fetch", api);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("local plugin registry", () => {
  it("shows the actual version and status, including blocked precedence", async () => {
    api.mockResolvedValueOnce(response([plugin("Animation", true), plugin("Panels", false), plugin("Legacy", true, true)]));
    await mount();
    expect(host.querySelector('[data-screen="plugins"] h1')?.textContent).toBe(en.pluginRegistry.title);
    expect(api).toHaveBeenCalledExactlyOnceWith(`${BASE}/plugins`, { method: "GET", signal: expect.any(AbortSignal) });
    expect(Array.from(host.querySelectorAll("li"), (row) => row.textContent)).toEqual([
      "Animation0.1.0Enabled", "Panels0.1.0Disabled", "Legacy0.1.0Blocked",
    ]);
    expect(host.querySelector("button")).toBeNull();
  });

  it("shows a read error and retries into the empty state", async () => {
    api.mockResolvedValueOnce(response({ error: "plugins_storage" }, 500));
    api.mockResolvedValueOnce(response([]));
    await mount();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Could not read installed plugins.");
    const retry = host.querySelector("button");
    expect(retry?.textContent).toBe("Try again");
    await act(async () => retry?.click());
    expect(api).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="status"]')?.textContent).toBe("No plugins installed.");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("treats a malformed response as an error", async () => {
    api.mockResolvedValueOnce(response([{ ...plugin("Bad", false), blocked: "false" }]));
    await mount();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.querySelector("li")).toBeNull();
  });

  it("uses the active locale for an empty registry", async () => {
    api.mockResolvedValueOnce(response([]));
    await mount(false, "ru");
    expect(host.querySelector("h1")?.textContent).toBe(ru.pluginRegistry.title);
    expect(host.querySelector('[role="status"]')?.textContent).toBe(ru.pluginRegistry.empty);
  });

  it("aborts a stale request and ignores its late reply even if fetch resolves", async () => {
    const stale = deferredResponse();
    const current = deferredResponse();
    api.mockReturnValueOnce(stale.promise).mockReturnValueOnce(current.promise);
    await mount(true);
    expect(api).toHaveBeenCalledTimes(2);
    expect(api.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(api.mock.calls[1][1]?.signal?.aborted).toBe(false);
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Reading installed plugins…");
    await act(async () => current.resolve(response([plugin("Current", true)])));
    await act(async () => stale.resolve(response([plugin("Stale", false)])));
    expect(host.querySelector("li")?.textContent).toBe("Current0.1.0Enabled");
  });
});
