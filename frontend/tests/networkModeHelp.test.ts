import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";

vi.stubGlobal("__APP_VERSION__", "0.0.0");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function tabWithin(row: HTMLElement) {
  // The DOM test environment does not perform the browser's default Tab navigation.
  const stops = [...row.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex="0"]')];
  const current = stops.findIndex((element) => element === document.activeElement);
  act(() => stops[current + 1].focus());
}

function description(field: HTMLElement) {
  const ids = field.getAttribute("aria-describedby");
  return ids?.split(/\s+/).map((id) => document.getElementById(id)?.textContent).join(" ");
}

it("explains offline mode and preserves the Network draft through a failed save and retry", async () => {
  const { BASE } = await import("../src/lib/api");
  const selectionWrite = vi.fn();
  const saveFailure = "The studio could not save the download limit.";
  let savedOffline = false;
  let savedLimit = 512;
  let rejectLimitSave = true;
  const fetchRequest = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === `${BASE}/engine/settings` && !init?.method) {
      return Response.json({ selection: { huggingface_mirror: "off" } });
    }
    if (url === `${BASE}/network` && !init?.method) {
      return Response.json({ offline: savedOffline, limit_kbps: savedLimit, missing: [], total_bytes: 0, optional_absent: 0 });
    }
    if (url === `${BASE}/engine/select` && init?.method === "POST") {
      const selection = JSON.parse(String(init.body));
      selectionWrite(selection);
      if (selection.key === "offline" && selection.value === "on") {
        savedOffline = true;
        return Response.json({});
      }
      if (selection.key === "download_limit_kbps") {
        if (rejectLimitSave) {
          rejectLimitSave = false;
          return new Response(saveFailure, { status: 500 });
        }
        savedLimit = Number(selection.value);
        return Response.json({});
      }
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", fetchRequest);
  const { default: NetworkMode } = await import("../src/components/settings/NetworkMode");
  const { default: SettingsModal } = await import("../src/components/settings/SettingsModal");
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t" });
  const onClose = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n },
    createElement(SettingsModal, {
      target: "network", request: 0, onClose,
      panes: { models: null, cloud: null, network: createElement(NetworkMode) },
    }),
  )));

  const dialog = host.querySelector('[role="dialog"]')!;
  const network = dialog.querySelector<HTMLElement>('[data-settings-part="offline"]')!;
  const offline = network.querySelector<HTMLButtonElement>('[role="switch"]')!;
  const limit = network.querySelector<HTMLInputElement>("#download-limit")!;
  const apply = [...network.querySelectorAll("button")].find((button) => button.textContent === en.shell.offline.limitApply)!;
  const tooltip = () => document.querySelector('[role="tooltip"]');

  tabWithin(network);
  expect(tooltip()?.textContent).toBe(en.shell.offline.hint);
  tabWithin(network);
  expect(document.activeElement).toBe(offline);
  expect(description(offline)).toBe(en.shell.offline.hint);
  tabWithin(network);
  expect(tooltip()?.textContent).toBe(en.partsBrowser.mirrorHint);
  tabWithin(network);
  const mirror = network.querySelectorAll<HTMLButtonElement>('[role="switch"]')[1];
  expect(document.activeElement).toBe(mirror);
  expect(mirror.getAttribute("aria-checked")).toBe("false");
  expect(description(mirror)).toBe(en.partsBrowser.mirrorHint);
  tabWithin(network);
  expect(document.activeElement).toBe(limit);
  expect(description(limit)).toBe(en.shell.offline.limitHint);
  expect(tooltip()?.textContent).toBe(en.shell.offline.limitHint);
  expect(limit.value).toBe("512");

  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(limit, "01024");
    limit.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(apply.disabled).toBe(false);

  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  act(() => { limit.dispatchEvent(escape); });
  expect(escape.defaultPrevented).toBe(true);
  expect(tooltip()).toBeNull();
  expect(document.activeElement).toBe(limit);
  expect(description(limit)).toBe(en.shell.offline.limitHint);
  expect(limit.value).toBe("01024");
  expect(offline.getAttribute("aria-checked")).toBe("false");
  expect([...host.querySelectorAll('[role="dialog"], [role="alertdialog"]')]).toEqual([dialog]);
  expect(onClose).not.toHaveBeenCalled();
  expect(selectionWrite).not.toHaveBeenCalled();

  await act(async () => { offline.click(); });
  expect(offline.getAttribute("aria-checked")).toBe("true");
  expect(description(offline)).toBe(en.shell.offline.hint);
  expect(limit.value).toBe("01024");
  expect(selectionWrite.mock.calls).toEqual([[{ key: "offline", value: "on" }]]);

  await act(async () => { apply.click(); });
  const failure = network.querySelector('[role="alert"]')!;
  expect(failure.textContent).toContain(saveFailure);
  expect(limit.value).toBe("01024");
  const retry = failure.querySelector("button")!;
  expect(retry.textContent).toBe(en.shell.problem.retry);
  await act(async () => { retry.click(); });

  expect(network.querySelector('[role="alert"]')).toBeNull();
  expect(selectionWrite.mock.calls).toEqual([
    [{ key: "offline", value: "on" }],
    [{ key: "download_limit_kbps", value: "1024" }],
    [{ key: "download_limit_kbps", value: "1024" }],
  ]);
  expect(limit.value).toBe("1024");
  expect(apply.disabled).toBe(true);
  expect(new Set(fetchRequest.mock.calls.map(([url]) => url))).toEqual(new Set([
    `${BASE}/network`,
    `${BASE}/engine/select`,
    `${BASE}/engine/settings`,
  ]));
});

it("opens and closes the Network panel in local-only mode without checking external catalogs", async () => {
  const { BASE } = await import("../src/lib/api");
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === `${BASE}/engine/settings` && !init?.method) {
      return Response.json({ selection: { huggingface_mirror: "off" } });
    }
    if (url === `${BASE}/network` && !init?.method) {
      return Response.json({ offline: true, limit_kbps: 512, missing: [], total_bytes: 0, optional_absent: 0 });
    }
    if (url === `${BASE}/engine/proxy/settings` && !init?.method) {
      return Response.json({ mode: "system", kind: "http", on: false, url: "", password_set: false, problem: null });
    }
    throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  const { default: SettingsHost } = await import("../src/components/settings/SettingsHost");
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t" });
  const host = document.body.appendChild(document.createElement("div"));
  const settingsRoot = createRoot(host);
  root = settingsRoot;
  const onClose = vi.fn(() => settingsRoot.render(null));
  await act(async () => settingsRoot.render(createElement(I18nextProvider, { i18n },
    createElement(SettingsHost, { target: "network", request: 0, onClose }),
  )));

  const dialog = host.querySelector('[role="dialog"]')!;
  const offline = dialog.querySelector('[data-settings-part="offline"] [role="switch"]')!;
  expect(offline.getAttribute("aria-checked")).toBe("true");
  const localReads = () => fetchMock.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"]).sort();
  expect(localReads()).toEqual([
    [`${BASE}/engine/proxy/settings`, "GET"],
    [`${BASE}/engine/settings`, "GET"],
    [`${BASE}/network`, "GET"],
  ]);

  const done = [...dialog.querySelectorAll("button")].find((button) => button.textContent === en.prefs.done)!;
  const requestsOnOpen = fetchMock.mock.calls.length;
  await act(async () => { done.click(); });
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(requestsOnOpen);
});
