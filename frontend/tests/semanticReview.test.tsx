import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import PreviewSettings from "../src/components/settings/PreviewSettings";
import { api } from "../src/lib/api";
import { useAssistantStore } from "../src/lib/assistant";
import i18n from "../src/lib/i18n";

afterEach(() => {
  useAssistantStore.setState({ status: null });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("updates only local semantic review, explains unavailable vision and keeps the last confirmed choice after a refusal", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(api, "engineSettings").mockResolvedValue({
    version: "test", selection: { image_metrics: "off" },
    choices: { local_backend: [], run_mode: [], preview_mode: ["off"], image_metrics: ["on", "off"] },
  });
  const selection = vi.spyOn(api, "setSelection");
  const status = (on: boolean) => Response.json({ config: { provider: "agent", semantic_review: on }, semantic_review_ready: false });
  let statusCalls = 0;
  let settingsCalls = 0;
  const fetch = vi.fn((url: string) => {
    if (url === "/assistant/status") return Promise.resolve(status(statusCalls++ === 0 ? false : true));
    if (url === "/assistant/settings") return Promise.resolve(settingsCalls++ === 0 ? status(true) : Response.json({ detail: "unavailable" }, { status: 400 }));
    return Promise.resolve(Response.json({}));
  });
  vi.stubGlobal("fetch", fetch);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<PreviewSettings />));
    const [metrics, semantic] = host.querySelectorAll<HTMLButtonElement>('[role="switch"]');
    expect(fetch.mock.calls[0][0]).toBe("/assistant/status");
    expect(semantic.getAttribute("aria-checked")).toBe("false");
    await act(async () => semantic.click());
    expect(fetch.mock.calls.find(call => call[0] === "/assistant/settings")).toEqual(["/assistant/settings", expect.objectContaining({
      method: "PUT", body: JSON.stringify({ semantic_review: true }),
    })]);
    expect(semantic.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain(i18n.t("semanticReview.inactive"));
    expect(metrics.getAttribute("aria-checked")).toBe("false");
    expect(selection).not.toHaveBeenCalled();
    await act(async () => semantic.click());
    expect(host.querySelector("[role=alert]")?.textContent).toContain(i18n.t("semanticReview.error"));
    expect(semantic.getAttribute("aria-checked")).toBe("true");
    expect(fetch.mock.calls[2]).toEqual(["/assistant/settings", expect.objectContaining({
      method: "PUT", body: JSON.stringify({ semantic_review: false }),
    })]);
    const retry = host.querySelector<HTMLButtonElement>("[role=alert] button");
    expect(retry?.textContent).toBe(i18n.t("create.prompt.retry"));
    await act(async () => retry!.click());
    expect(host.querySelector("[role=alert]")).toBeNull();
    expect(semantic.getAttribute("aria-checked")).toBe("true");
    expect(metrics.getAttribute("aria-checked")).toBe("false");
    expect(selection).not.toHaveBeenCalled();
    // Retrying reads the confirmed status; PreviewSettings no longer mounts the detector.
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "/assistant/status", "/assistant/settings", "/assistant/settings", "/assistant/status",
    ]);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
