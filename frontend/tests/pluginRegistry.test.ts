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
const sha256 = "a".repeat(64);
const permissions = { network: ["loopback", "internet"], folders: ["plugin_data", "projects_read"], processes: true };
const plugin = (name: string, enabled: boolean, blocked = false) => ({
  manifest: { id: name.toLowerCase(), name, version: "0.1.0", permissions }, sha256, enabled, blocked,
});

function button(container: ParentNode, label: string): HTMLButtonElement {
  const match = [...container.querySelectorAll("button")].find((button) => button.textContent === label);
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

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

describe("local plugin registry", () => {
  it("shows the actual version and status, including blocked precedence", async () => {
    api.mockResolvedValueOnce(response([plugin("Animation", true), plugin("Panels", false), plugin("Legacy", true, true)]));
    await mount();
    expect(host.querySelector('[data-screen="plugins"] h1')?.textContent).toBe(en.pluginRegistry.title);
    expect(api).toHaveBeenCalledExactlyOnceWith(`${BASE}/plugins`, { method: "GET", signal: expect.any(AbortSignal) });
    const rows = [...host.querySelectorAll("li")];
    expect(rows.map((row) => [...row.querySelectorAll("p, span")].slice(0, 3).map((field) => field.textContent))).toEqual([
      ["Animation", "0.1.0", en.pluginRegistry.enabled],
      ["Panels", "0.1.0", en.pluginRegistry.disabled],
      ["Legacy", "0.1.0", en.pluginRegistry.blocked],
    ]);
    expect(button(rows[0], en.pluginRegistry.disableAction)).toBeDefined();
    expect(button(rows[1], en.pluginRegistry.enableAction)).toBeDefined();
    expect(Array.from(rows[2].querySelectorAll("button"), (action) => action.textContent))
      .not.toContain(en.pluginRegistry.enableAction);
    expect(Array.from(rows[2].querySelectorAll("button"), (action) => action.textContent))
      .not.toContain(en.pluginRegistry.disableAction);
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

  it.each([
    { ...plugin("Bad", false), sha256: "A".repeat(64) },
    { ...plugin("Bad", false), manifest: { ...plugin("Bad", false).manifest, permissions: { ...permissions, network: ["loopback", "loopback"] } } },
    { ...plugin("Bad", false), manifest: { ...plugin("Bad", false).manifest, permissions: { ...permissions, folders: ["hidden"] } } },
  ])("refuses an unsafe registry row %# before offering approval", async (invalid) => {
    api.mockResolvedValueOnce(response([invalid]));
    await mount();
    expect(host.querySelector("li")).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(en.pluginRegistry.error);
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
    expect(host.querySelector("li")?.textContent).toBe("Current0.1.0EnabledDisable");
  });

  it("opens a named dialog with focus on Cancel and makes no request when canceled", async () => {
    api.mockResolvedValueOnce(response([plugin("Animation", false)]));
    await mount();
    const trigger = button(host, en.pluginRegistry.enableAction);
    trigger.focus();
    await act(async () => trigger.click());
    const dialog = host.querySelector("dialog[open]")!;
    const cancel = button(dialog, en.common.cancel);
    expect(dialog.querySelector("h2")?.textContent).toBe("Enable Animation?");
    expect([...dialog.querySelectorAll("dt")].map((term) => term.textContent)).toEqual(["Network", "Folders", "Processes"]);
    for (const scope of ["Loopback only", "Internet", "Plugin data", "Read projects", "Launch processes"]) {
      expect(dialog.textContent).toContain(scope);
    }
    expect(document.activeElement).toBe(cancel);
    expect(api).toHaveBeenCalledTimes(1);
    await act(async () => cancel.click());
    expect(host.querySelector("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("posts exactly one approval with the shown empty scopes and digest before applying the result", async () => {
    const selected = plugin("Animation", false);
    selected.manifest.permissions = { network: [], folders: [], processes: false };
    const result = deferredResponse();
    api.mockResolvedValueOnce(response([selected])).mockReturnValueOnce(result.promise);
    await mount();
    await act(async () => button(host, en.pluginRegistry.enableAction).click());
    const dialog = host.querySelector("dialog")!;
    expect([...dialog.querySelectorAll("dd")].map((scope) => scope.textContent)).toEqual(["None", "None", "None"]);
    const confirm = button(dialog, en.pluginRegistry.approveAction);
    await act(async () => { confirm.click(); confirm.click(); });
    expect(api).toHaveBeenCalledTimes(2);
    expect(api.mock.calls[1]).toEqual([`${BASE}/plugins/animation/enable`, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: expect.any(AbortSignal),
      body: JSON.stringify({ approved_permissions: selected.manifest.permissions, expected_sha256: sha256 }),
    }]);
    expect(button(host, en.pluginRegistry.enableAction).disabled).toBe(true);
    expect(host.querySelector("li span")?.textContent).toBe("Disabled");
    await act(async () => result.resolve(response({ ...selected, enabled: true })));
    expect(button(host, en.pluginRegistry.disableAction).disabled).toBe(false);
    expect(host.querySelector("li span")?.textContent).toBe("Enabled");
  });

  it("disables using an empty body and applies the server row", async () => {
    api.mockResolvedValueOnce(response([plugin("Animation", true)])).mockResolvedValueOnce(response(plugin("Animation", false)));
    await mount();
    await act(async () => button(host, en.pluginRegistry.disableAction).click());
    expect(api.mock.calls[1]).toEqual([`${BASE}/plugins/animation/disable`, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: expect.any(AbortSignal), body: "{}",
    }]);
    expect(button(host, en.pluginRegistry.enableAction)).not.toBeNull();
  });

  it.each([
    [409, "plugins_changed", "packageChanged"],
    [403, "plugins_blocked", "nowBlocked"],
    [403, "plugins_scope", "scopeChanged"],
    [404, "plugins_not_found", "pluginMissing"],
  ] as const)("reloads on %i %s and keeps the refusal visible", async (status, code, label) => {
    const refreshed = { ...plugin("Animation", false, code === "plugins_blocked"), sha256: "b".repeat(64) };
    api.mockResolvedValueOnce(response([plugin("Animation", false)]))
      .mockResolvedValueOnce(response({ error: code }, status))
      .mockResolvedValueOnce(response(code === "plugins_not_found" ? [] : [refreshed]));
    await mount();
    await act(async () => button(host, en.pluginRegistry.enableAction).click());
    await act(async () => button(host.querySelector("dialog")!, en.pluginRegistry.approveAction).click());
    expect(api.mock.calls[2]).toEqual([`${BASE}/plugins`, { method: "GET", signal: expect.any(AbortSignal) }]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(en.pluginRegistry[label]);
    if (code === "plugins_blocked") {
      const row = host.querySelector("li")!;
      expect(row.querySelector("span")?.textContent).toBe(en.pluginRegistry.blocked);
      const actions = Array.from(row.querySelectorAll("button"), (action) => action.textContent);
      expect(actions).not.toContain(en.pluginRegistry.enableAction);
      expect(actions).not.toContain(en.pluginRegistry.disableAction);
    }
    if (code === "plugins_not_found") expect(host.querySelector("li")).toBeNull();
    expect(host.querySelector("dialog")).toBeNull();
  });

  it.each(["wrong id", "network"] as const)("reloads after an unconfirmed %s change without applying the reply", async (problem) => {
    api.mockResolvedValueOnce(response([plugin("Animation", true)]));
    if (problem === "wrong id") api.mockResolvedValueOnce(response(plugin("Other", false)));
    else api.mockRejectedValueOnce(new TypeError("fetch failed"));
    api.mockResolvedValueOnce(response([plugin("Animation", true)]));
    await mount();
    await act(async () => button(host, en.pluginRegistry.disableAction).click());
    expect(api).toHaveBeenCalledTimes(3);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(en.pluginRegistry.unconfirmed);
    expect(host.querySelector("li")?.textContent).toBe("Animation0.1.0EnabledDisable");
  });

  it("refuses an invalid replacement and can approve the prior row after a local refresh", async () => {
    const prior = plugin("Animation", false);
    const enabled = { ...prior, enabled: true };
    const refresh = deferredResponse();
    api.mockResolvedValueOnce(response([prior]))
      .mockResolvedValueOnce(response({ ...enabled, blocked: true }))
      .mockReturnValueOnce(refresh.promise)
      .mockResolvedValueOnce(response(enabled));
    await mount();
    await act(async () => button(host, en.pluginRegistry.enableAction).click());
    await act(async () => button(host.querySelector("dialog")!, en.pluginRegistry.approveAction).click());

    expect(api).toHaveBeenCalledTimes(3);
    expect(api).toHaveBeenNthCalledWith(3, `${BASE}/plugins`, { method: "GET", signal: expect.any(AbortSignal) });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(en.pluginRegistry.unconfirmed);
    expect(host.querySelector("li")).toBeNull();
    expect(host.querySelector("dialog")).toBeNull();

    await act(async () => refresh.resolve(response([prior])));
    const row = host.querySelector("li")!;
    expect(Array.from(row.querySelectorAll("p, span"), (field) => field.textContent).slice(0, 3))
      .toEqual([prior.manifest.name, prior.manifest.version, en.pluginRegistry.disabled]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(en.pluginRegistry.unconfirmed);
    await act(async () => button(row, en.pluginRegistry.enableAction).click());
    await act(async () => button(host.querySelector("dialog")!, en.pluginRegistry.approveAction).click());

    expect(api).toHaveBeenCalledTimes(4);
    expect(api).toHaveBeenNthCalledWith(4, `${BASE}/plugins/animation/enable`, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: expect.any(AbortSignal),
      body: JSON.stringify({ approved_permissions: permissions, expected_sha256: sha256 }),
    });
    const approvedRow = host.querySelector("li")!;
    expect(Array.from(approvedRow.querySelectorAll("p, span"), (field) => field.textContent).slice(0, 3))
      .toEqual([prior.manifest.name, prior.manifest.version, en.pluginRegistry.enabled]);
    expect(button(approvedRow, en.pluginRegistry.disableAction)).toBeDefined();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("ignores a late mutation after the screen is replaced", async () => {
    const result = deferredResponse();
    api.mockResolvedValueOnce(response([plugin("Animation", true)])).mockReturnValueOnce(result.promise);
    await mount();
    await act(async () => button(host, en.pluginRegistry.disableAction).click());
    const signal = api.mock.calls[1][1]?.signal;
    await act(async () => root.render(null));
    expect(signal?.aborted).toBe(true);
    await act(async () => result.resolve(response({ error: "plugins_changed" }, 409)));
    expect(api).toHaveBeenCalledTimes(2);
    expect(host.children).toHaveLength(0);
  });
});
