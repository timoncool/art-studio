import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";
import DiagnosticsPanel from "../src/components/settings/DiagnosticsPanel";
import { BASE } from "../src/lib/api";
import en from "../src/locales/en.json";

let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("retries a coded Diagnostics read failure and copies only the safe report on click", async () => {
  const code = "diagnostics_unavailable";
  const detail = "The system report is temporarily unavailable.";
  const reportText = "System report ready";
  const readDiagnostics = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: code, detail }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({
      text: reportText,
      report: { gpu: { nvidia: false, cuda13Ok: false, minDriver: 0, minCompute: "", cards: [] } },
    }));
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === `${BASE}/diagnostics`) return readDiagnostics(init?.method ?? "GET");
    if (url === `${BASE}/diagnostics/crash`) return Promise.resolve(Response.json({ last: null, table: [] }));
    throw new Error(`Unexpected request: ${url}`);
  });
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  vi.stubGlobal("__APP_VERSION__", "0.0.0");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  const host = document.createElement("div");
  document.body.append(host);
  const panelRoot = createRoot(host);
  root = panelRoot;
  await act(async () => panelRoot.render(createElement(I18nextProvider, { i18n }, createElement(DiagnosticsPanel))));

  const alert = host.querySelector('[role="alert"]');
  const retry = alert?.querySelector("button");
  const copy = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === i18n.t("diag.copy"));
  expect(alert?.textContent).toContain(detail);
  expect(alert?.textContent).toContain(i18n.t("shell.problem.code", { code }));
  expect(retry?.textContent).toBe(i18n.t("diag.refresh"));
  expect(copy?.disabled).toBe(true);
  expect(readDiagnostics.mock.calls).toEqual([["GET"]]);

  await act(async () => retry?.click());

  expect(readDiagnostics.mock.calls).toEqual([["GET"], ["GET"]]);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector("pre")?.textContent).toBe(reportText);
  expect(copy?.disabled).toBe(false);
  expect(writeText).not.toHaveBeenCalled();

  await act(async () => copy?.click());

  expect(writeText.mock.calls).toEqual([[reportText]]);
  expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([
    `${BASE}/diagnostics`,
    `${BASE}/diagnostics`,
    `${BASE}/diagnostics/crash`,
  ]);
});
