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

it("offers keyboard help on the Network fields without applying or leaving the draft", async () => {
  const selectionWrite = vi.fn();
  let savedLimit = 512;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/network") && !init?.method) {
      return Response.json({ offline: false, limit_kbps: savedLimit, missing: [], total_bytes: 0, optional_absent: 0 });
    }
    if (url.endsWith("/engine/select") && init?.method === "POST") {
      const selection = JSON.parse(String(init.body));
      selectionWrite(selection);
      savedLimit = Number(selection.value);
      return Response.json({});
    }
    throw new Error(`Unexpected request: ${url}`);
  });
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

  await act(async () => { apply.click(); });
  expect(selectionWrite.mock.calls).toEqual([[{ key: "download_limit_kbps", value: "1024" }]]);
  expect(limit.value).toBe("1024");
  expect(apply.disabled).toBe(true);
});
