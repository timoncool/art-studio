import { createInstance } from "i18next";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PluginsScreen from "../src/components/plugins/PluginsScreen";
import type { InstalledPlugin } from "../src/components/plugins/client";
import { BASE } from "../src/lib/api";
import en from "../src/locales/en.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const api = vi.fn<typeof fetch>();
const installed: InstalledPlugin = {
  manifest: { id: "animation", name: "Animation", version: "0.1.0", permissions: { network: [], folders: [], processes: false } },
  sha256: "a".repeat(64), enabled: true, blocked: false,
};

function button(label: string): HTMLButtonElement {
  const match = [...host.querySelectorAll("button")].find((control) => control.textContent === label);
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

function deferredResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

async function mount() {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  await act(async () => root.render(<I18nextProvider i18n={i18n}><PluginsScreen /></I18nextProvider>));
}

beforeEach(() => {
  api.mockReset();
  vi.stubGlobal("fetch", api);
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps controls inert while disabling and only offers approval for the returned zero-scope row", async () => {
  const result = deferredResponse();
  const other: InstalledPlugin = {
    ...installed, enabled: false, manifest: { ...installed.manifest, id: "panels", name: "Panels" },
  };
  api.mockResolvedValueOnce(Response.json([installed, other])).mockReturnValueOnce(result.promise);
  await mount();
  const disable = button(en.pluginRegistry.disableAction);
  const otherEnable = button(en.pluginRegistry.enableAction);
  disable.focus();
  await act(async () => { disable.click(); disable.click(); otherEnable.click(); });
  expect(document.activeElement).toBe(host.querySelector("h1"));
  expect(disable.disabled).toBe(true);
  expect(otherEnable.disabled).toBe(true);
  expect(host.querySelector("dialog")).toBeNull();
  expect(host.querySelector("li span")?.textContent).toBe(en.pluginRegistry.enabled);

  const updated = { ...installed, enabled: false, manifest: { ...installed.manifest, version: "0.2.0" } };
  await act(async () => result.resolve(Response.json(updated)));
  expect(host.querySelector("li span")?.textContent).toBe(en.pluginRegistry.disabled);
  const enable = button(en.pluginRegistry.enableAction);
  expect(enable.disabled).toBe(false);
  await act(async () => enable.click());
  expect(host.querySelector("dialog[open]")?.textContent).toContain(updated.manifest.version);
  expect([...host.querySelectorAll("dialog dd")].map((scope) => scope.textContent)).toEqual([
    en.pluginRegistry.scopeNone, en.pluginRegistry.scopeNone, en.pluginRegistry.scopeNone,
  ]);
  expect(document.activeElement).toBe(button(en.common.cancel));
  await act(async () => button(en.common.cancel).click());
  expect(document.activeElement).toBe(enable);
  expect(api.mock.calls).toEqual([
    [`${BASE}/plugins`, { method: "GET", signal: expect.any(AbortSignal) }],
    [`${BASE}/plugins/animation/disable`, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: expect.any(AbortSignal), body: "{}",
    }],
  ]);
});

it("keeps stale actions unavailable after refusal and explicitly retries a failed refresh", async () => {
  const refresh = deferredResponse();
  api.mockResolvedValueOnce(Response.json([installed]))
    .mockResolvedValueOnce(Response.json({ error: "plugins_changed" }, { status: 409 }))
    .mockReturnValueOnce(refresh.promise)
    .mockResolvedValueOnce(Response.json([{ ...installed, enabled: false, blocked: true, sha256: "b".repeat(64) }]));
  await mount();
  const disable = button(en.pluginRegistry.disableAction);
  disable.focus();
  await act(async () => disable.click());
  expect(document.activeElement).toBe(host.querySelector("h1"));
  expect(host.querySelector("li")).toBeNull();
  expect(host.querySelector('p[role="alert"]')?.textContent).toBe(en.pluginRegistry.packageChanged);
  expect(host.querySelector('p[role="status"]')?.textContent).toBe(en.pluginRegistry.loading);

  await act(async () => refresh.resolve(Response.json({ error: "plugins_storage" }, { status: 500 })));
  expect(host.querySelector("li")).toBeNull();
  expect(api).toHaveBeenCalledTimes(3);
  const retry = button(en.shell.problem.retry);
  retry.focus();
  await act(async () => retry.click());
  expect(document.activeElement).toBe(host.querySelector("h1"));
  expect(host.querySelector("li span")?.textContent).toBe(en.pluginRegistry.blocked);
  expect(host.querySelector("button, dialog")).toBeNull();
  expect(api.mock.calls.map(([url, options]) => [url, options?.method])).toEqual([
    [`${BASE}/plugins`, "GET"], [`${BASE}/plugins/animation/disable`, "POST"],
    [`${BASE}/plugins`, "GET"], [`${BASE}/plugins`, "GET"],
  ]);
});
