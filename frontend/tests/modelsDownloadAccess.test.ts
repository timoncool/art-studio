import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelInstall } from "../src/components/create/useModelInstall";
import DownloadsBar from "../src/components/models/DownloadsBar";
import { useAssets } from "../src/components/models/assetsStore";
import type { DownloadJob } from "../src/lib/api";

vi.hoisted(() => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ active: null })));
});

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
  it.each([[401, "Cancel"], [403, "Escape"], [0, "backdrop"]] as const)("handles upstream status %i and returns focus after %s", (status, dismiss) => {
    const cause = status ? "Upstream HTTP " + status : "Connection unavailable";
    const cancelDownloads = vi.fn();
    useAssets.setState({
      cancelDownloads,
      job: {
        id: "original-weights", ids: ["original"], label: "Original weights",
        status: "failed", phase: "download", downloaded: 1, total: 10, speedBps: 0, waitingS: 0,
        parts: [], errorCode: status ? "http_status" : "network", error: cause, startedAt: 0, updatedAt: 0,
      },
      waiting: [{
        ask: { source: "hf", entry: "owner/model", version: "v1", file: "q4.gguf", adult: false, accept_unverified: false },
        name: "Krea 2 Turbo Q4_K_M", bytes: 10, url: null, problem: null, ran: false, part: 0, old: [], then: "ask",
      }],
    });
    act(() => root.render(createElement(DownloadsBar, { install })));

    const [failed, available] = host.querySelectorAll(".md-bar-rows > li");
    expect(failed.textContent).toContain(cause);
    expect(failed.textContent?.includes("models.alert.terms")).toBe(status !== 0);
    expect(available.textContent).toContain("Krea 2 Turbo Q4_K_M");
    expect(available.textContent).toContain("models.bar.waits");
    expect(available.textContent).not.toContain("models.alert.terms");

    const remove = failed.querySelector<HTMLButtonElement>('button[aria-label="models.bar.drop"]');
    expect(remove?.disabled).toBe(false);
    remove?.focus();
    act(() => remove?.click());
    const dialog = host.querySelector('[role="alertdialog"]');
    const cancel = dialog?.querySelector<HTMLButtonElement>("button");
    expect(cancel?.textContent?.trim()).toBe("common.cancel");
    expect(cancel?.disabled).toBe(false);
    expect(document.activeElement).toBe(dialog?.querySelectorAll("button")[1]);
    act(() => {
      if (dismiss === "Cancel") cancel?.click();
      else if (dismiss === "Escape") window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      else (dialog?.parentElement as HTMLElement | null)?.click();
    });
    expect(document.activeElement).toBe(remove);
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(cancelDownloads).not.toHaveBeenCalled();
    expect(install.start).not.toHaveBeenCalled();
  });
});

it.each(["Cancel", "Confirm"])("focuses Downloads after %s when the only job finishes", (action) => {
  const cancelDownloads = vi.fn();
  const job = {
    id: "quantized-weights", ids: ["image-krea2-turbo"],
    status: "downloading", phase: "download", downloaded: 1, total: 10, speedBps: 0, waitingS: 0,
    parts: [], startedAt: 0, updatedAt: 0,
  } as const;
  useAssets.setState({ job: { ...job, ids: [...job.ids], parts: [] }, cancelDownloads });
  act(() => root.render(createElement(DownloadsBar, { install })));

  const remove = host.querySelector<HTMLButtonElement>('button[aria-label="models.bar.drop"]');
  act(() => remove?.click());
  expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();

  act(() => useAssets.setState({ job: { ...job, ids: [...job.ids], parts: [], downloaded: 10, status: "completed" } }));
  expect(remove?.isConnected).toBe(false);
  const dialog = host.querySelector('[role="alertdialog"]');
  expect(dialog).not.toBeNull();
  const button = dialog?.querySelectorAll("button")[action === "Cancel" ? 0 : 1];
  act(() => button?.click());

  const heading = host.querySelector(".md-kick");
  expect(heading?.textContent).toBe("models.bar.title");
  expect(document.activeElement).toBe(heading);
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(cancelDownloads).not.toHaveBeenCalled();
  expect(install.start).not.toHaveBeenCalled();
});

it.each(["row", "queue"] as const)("keeps the successor active after a stale %s confirmation", async (scope) => {
  const target: DownloadJob = {
    id: "target-download", ids: ["target-weights"], label: "Target weights",
    status: "downloading", phase: "download", downloaded: 4, total: 10,
    speedBps: 0, waitingS: 0, parts: [], startedAt: 0, updatedAt: 0,
  };
  const next: DownloadJob = {
    ...target, id: "next-download", ids: ["next-weights"], label: "Next weights", downloaded: 2,
  };
  const waiting = [{
    ask: { source: "hf", entry: "owner/model", version: "v1", file: "later.gguf", adult: false, accept_unverified: false },
    name: "Later weights", bytes: 10, url: null, problem: null, ran: false, part: 0, old: [], then: "ask",
  }] satisfies ReturnType<typeof useAssets.getState>["waiting"];
  const requests: { path: string; method: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit) => {
    const body: unknown = typeof options.body === "string" ? JSON.parse(options.body) : null;
    requests.push({ path: new URL(path).pathname, method: options.method ?? "GET", body });
    return Response.json({ paused: true });
  }));
  useAssets.setState({ job: target, waiting, drive: vi.fn(async () => {}) });
  act(() => root.render(createElement(DownloadsBar, { install })));

  const buttons = () => Array.from(host.querySelectorAll("button"));
  const remove = () => host.querySelector<HTMLButtonElement>('button[aria-label="models.bar.drop"]');
  const dialog = () => host.querySelector('[role="alertdialog"]');
  const confirm = () => dialog()!.querySelectorAll("button")[1];
  const trigger = scope === "row" ? remove()! : buttons().find((button) => button.textContent === "models.bar.cancelQueue")!;
  act(() => trigger.click());
  expect(dialog()).not.toBeNull();

  act(() => {
    useAssets.setState({ job: { ...target, status: "completed", downloaded: target.total } });
    useAssets.setState({ job: next });
  });
  const nextRow = host.querySelector(".md-bar-rows > li");
  expect(nextRow?.textContent).toContain("Next weights");
  expect(nextRow?.textContent).toContain("downloads.pause");
  expect(nextRow?.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("20");

  await act(async () => { confirm().click(); });
  expect(dialog()).toBeNull();
  expect(requests).toEqual([]);
  expect(useAssets.getState().job).toEqual(next);
  expect(useAssets.getState().waiting).toEqual(waiting);
  expect(document.activeElement).toBe(host.querySelector(".md-kick"));

  act(() => remove()!.click());
  expect(dialog()?.textContent).toContain("models.bar.dropTitle");
  await act(async () => { confirm().click(); });
  expect(requests).toEqual([{
    path: "/setup/cancel", method: "POST", body: { expectedJobId: next.id },
  }]);
});
