import { createInstance } from "i18next";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider, useTranslation } from "react-i18next";
import { expect, it, vi } from "vitest";
import SettingsHost from "../src/components/settings/SettingsHost";
import { BASE, type OpenRouterSettings } from "../src/lib/api";
import en from "../src/locales/en.json";

function CloudSettings() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return open
    ? <SettingsHost target="cloud" request={1} onClose={() => setOpen(false)} />
    : <button onClick={() => setOpen(true)}>{t("prefs.title")}</button>;
}

it("refuses to check an empty OpenRouter key and only reads local settings on open and close", async () => {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const settingsUrl = `${BASE}/engine/openrouter/settings`;
  const policyUrl = `${BASE}/cloud/policy`;
  const engineUrl = `${BASE}/engine/settings`;
  const estimatesUrl = `${BASE}/cloud/estimates`;
  const settings: OpenRouterSettings = {
    configured: false,
    source: null,
    environment_variable: "OPENROUTER_API_KEY",
  };
  const fetchRequest = vi.fn(async (input: string, init?: RequestInit) => {
    const request = new Request(new URL(input, location.href), init);
    if (request.url === new URL(policyUrl, location.href).href && request.method === "GET") {
      return Response.json({ mode: "local", stages: { create: "local", edit: "local", upscale: "local" } });
    }
    if (request.url === new URL(engineUrl, location.href).href && request.method === "GET") {
      return Response.json({ selection: { run_mode: "local" } });
    }
    if (request.url === new URL(estimatesUrl, location.href).href && request.method === "GET") {
      return Response.json({ catalog_available: false, estimates: [] });
    }
    if (request.url !== new URL(settingsUrl, location.href).href || request.method !== "GET") {
      throw new Error(`Unexpected request: ${request.method} ${request.url}`);
    }
    return Response.json(settings);
  });

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetchRequest);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(<I18nextProvider i18n={i18n}><CloudSettings /></I18nextProvider>));
    expect(fetchRequest).not.toHaveBeenCalled();
    const opener = host.querySelector("button");
    if (!opener) throw new Error("Missing settings opener");
    await act(async () => opener.click());

    const dialog = host.querySelector('[role="dialog"]');
    if (!dialog) throw new Error("Missing settings dialog");
    const pane = dialog.querySelector('[data-settings-part="key"]');
    if (!pane) throw new Error("Missing cloud key pane");
    const input = pane.querySelector<HTMLInputElement>(`input[aria-label="${en.secrets.orTitle}"]`);
    expect(input).toMatchObject({
      type: "password",
      value: "",
      placeholder: en.secrets.orPlaceholder,
      disabled: false,
    });
    expect(dialog.textContent).toContain(en.prefs.sections.cloudHint);
    expect(pane.querySelector(`[aria-label="${en.frame.tips.openrouter}"]`)).not.toBeNull();

    const check = Array.from(pane.querySelectorAll("button")).find((button) => button.textContent === en.secrets.orVerify);
    if (!check) throw new Error("Missing key check button");
    expect(check.disabled).toBe(true);
    await act(async () => check.click());
    expect(dialog.textContent).toContain(en.settings.estimate.missing);
    expect(fetchRequest.mock.calls).toEqual([
      [settingsUrl, { headers: expect.any(Headers) }],
      [policyUrl, { headers: expect.any(Headers) }],
      [engineUrl, { headers: expect.any(Headers) }],
      [estimatesUrl, { headers: expect.any(Headers) }],
    ]);

    const done = Array.from(dialog.querySelectorAll("button")).find((button) => button.textContent === en.prefs.done);
    if (!done) throw new Error("Missing settings Done button");
    await act(async () => done.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(fetchRequest).toHaveBeenCalledTimes(4);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
