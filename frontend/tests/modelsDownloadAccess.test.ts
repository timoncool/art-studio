import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelInstall } from "../src/components/create/useModelInstall";
import DownloadsBar from "../src/components/models/DownloadsBar";
import { useAssets } from "../src/components/models/assetsStore";

vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const install: ModelInstall = {
  status: null, downloading: false, asking: null, error: null, statusError: null,
  clearError: vi.fn(), reload: vi.fn(), ask: vi.fn(), start: vi.fn(), pause: vi.fn(),
  view: vi.fn(),
};
let host: HTMLDivElement;
let root: Root;
let original: ReturnType<typeof useAssets.getState>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  original = useAssets.getState();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useAssets.setState(original, true);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("access failures in Models downloads", () => {
  it.each([401, 403])("shows access guidance after an upstream %i and keeps the other file and Cancel available", (status) => {
    const cause = "Upstream HTTP " + status;
    const cancelDownloads = vi.fn();
    useAssets.setState({
      cancelDownloads,
      job: {
        id: "original-weights", ids: ["original"], label: "Original weights",
        status: "failed", phase: "download", downloaded: 1, total: 10, speedBps: 0, waitingS: 0,
        parts: [], errorCode: "http_status", error: cause, startedAt: 0, updatedAt: 0,
      },
      waiting: [{
        ask: { source: "hf", entry: "owner/model", version: "v1", file: "q4.gguf", adult: false, accept_unverified: false },
        name: "Krea 2 Turbo Q4_K_M", bytes: 10, url: null, problem: null, ran: false, part: 0, old: [], then: "ask",
      }],
    });
    act(() => root.render(createElement(DownloadsBar, { install })));

    const [failed, available] = host.querySelectorAll(".md-bar-rows > li");
    expect(failed.textContent).toContain(cause);
    expect(failed.textContent).toContain("models.alert.terms");
    expect(available.textContent).toContain("Krea 2 Turbo Q4_K_M");
    expect(available.textContent).toContain("models.bar.waits");
    expect(available.textContent).not.toContain("models.alert.terms");

    const remove = failed.querySelector<HTMLButtonElement>('button[aria-label="models.bar.drop"]');
    expect(remove?.disabled).toBe(false);
    act(() => remove?.click());
    const dialog = host.querySelector('[role="alertdialog"]');
    const cancel = dialog?.querySelector<HTMLButtonElement>("button");
    expect(cancel?.textContent?.trim()).toBe("common.cancel");
    expect(cancel?.disabled).toBe(false);
    act(() => cancel?.click());
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(cancelDownloads).not.toHaveBeenCalled();
    expect(install.start).not.toHaveBeenCalled();
  });
});
