import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import PrivacySection from "../src/components/settings/PrivacySection";
import type { Privacy } from "../src/lib/api";
import type { HubState } from "../src/lib/studioHub";

vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

it("mounts with no consent, previews only the outgoing response, and records only explicit choices", async () => {
  let telemetry: HubState["telemetry"] = {
    enabled: false, acknowledged: false, disabledByEnv: false, install: null,
  };
  const privacy: Privacy = {
    rows: [],
    consents: [
      { id: "download", given: false, text: "Allow downloads" },
      { id: "memory_weights_to_ram", given: false, text: "Allow memory spill" },
    ],
    hub: { code: "statistics_off", detail: "Statistics are off" },
  };
  const report = { day: "2026-12-03", runs: 2 };
  const requests: string[] = [];
  const writeTelemetry = vi.fn((body: RequestInit["body"]) => {
    if (body !== '{"enabled":true,"acknowledge":true}') {
      throw new Error(`Unexpected telemetry choice: ${String(body)}`);
    }
    telemetry = { ...telemetry, enabled: true, acknowledged: true };
    return Response.json(telemetry);
  });
  writeTelemetry.mockImplementationOnce(() =>
    Response.json({ code: "offline", detail: "Statistics are unavailable" }, { status: 403 }),
  );

  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const { pathname } = new URL(input, "http://localhost");
    const request = `${init?.method ?? "GET"} ${pathname}`;
    requests.push(request);
    switch (request) {
      case "GET /v1/hub/state":
        return Response.json({ telemetry, source: null, fetchedAt: null, lastError: null, items: [] });
      case "GET /privacy":
        return Response.json(privacy);
      case "GET /hub/outgoing":
        return Response.json({ report: telemetry.enabled ? report : null, new_fields: true, started: telemetry.enabled });
      case "POST /v1/hub/telemetry":
        return writeTelemetry(init?.body);
      default:
        throw new Error(`Unexpected privacy request: ${request}`);
    }
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  function checkbox(label: string) {
    const match = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
      .find((input) => input.labels?.[0]?.textContent?.startsWith(label));
    if (!match) throw new Error(`Missing checkbox: ${label}`);
    return match;
  }

  function previewButton() {
    const match = [...host.querySelectorAll("button")].find((button) => button.textContent === "hub.what");
    if (!match) throw new Error("Missing telemetry preview button");
    return match;
  }

  try {
    await act(async () => root.render(<PrivacySection />));
    const statistics = checkbox("hub.checkbox");
    expect(statistics.checked).toBe(false);
    expect(statistics.disabled).toBe(false);
    expect(checkbox("Allow downloads").checked).toBe(false);
    expect(checkbox("Allow memory spill").checked).toBe(false);
    expect(checkbox("Allow memory spill").disabled).toBe(true);
    expect(requests.toSorted()).toEqual(["GET /privacy", "GET /v1/hub/state"]);

    await act(async () => previewButton().click());
    const dialog = host.querySelector('[role="dialog"][aria-label="hub.what"]');
    expect(dialog?.textContent).toContain("shell.hub.notStarted");
    expect(dialog?.textContent).toContain("hub.nothing");
    expect(dialog?.querySelector("pre")).toBeNull();
    expect(requests.slice(2)).toEqual(["GET /hub/outgoing"]);
    const close = dialog?.querySelector<HTMLButtonElement>('button[aria-label="news.close"]');
    if (!close) throw new Error("Missing telemetry preview close button");
    await act(async () => close.click());
    expect(writeTelemetry).not.toHaveBeenCalled();

    await act(async () => statistics.click());
    expect(writeTelemetry).toHaveBeenCalledExactlyOnceWith('{"enabled":true,"acknowledge":true}');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Statistics are unavailable (offline)");
    expect(statistics.checked).toBe(false);

    await act(async () => statistics.click());
    expect(writeTelemetry).toHaveBeenCalledTimes(2);
    expect(statistics.checked).toBe(true);
    expect(host.querySelector('[role="alert"]')).toBeNull();

    await act(async () => previewButton().click());
    const outgoing = host.querySelector('[role="dialog"]');
    expect(outgoing?.textContent).toContain("shell.hub.newFields");
    expect(outgoing?.querySelector("pre")?.textContent).toBe(JSON.stringify(report, null, 2));
    expect(requests.filter((request) => ![
      "GET /privacy", "GET /v1/hub/state", "GET /hub/outgoing",
    ].includes(request))).toEqual(["POST /v1/hub/telemetry", "POST /v1/hub/telemetry"]);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
