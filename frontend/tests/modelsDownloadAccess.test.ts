import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useModelInstall, type ModelInstall } from "../src/components/create/useModelInstall";
import DownloadsBar from "../src/components/models/DownloadsBar";
import InstallSheet from "../src/components/models/InstallSheet";
import { useAssets } from "../src/components/models/assetsStore";
import type { DownloadJob } from "../src/lib/api";
import type { Entry, FileRef, Version } from "../src/lib/catalog";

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

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((complete) => { resolve = complete; });
  return { promise, resolve };
}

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
  vi.useRealTimers();
});

it.each([
  { bytes: 0, sha256: "a".repeat(64), missing: "size" },
  { bytes: 10, sha256: null, missing: "SHA-256" },
])("blocks a public catalog file when its $missing is unknown", ({ bytes, sha256 }) => {
  const file: FileRef = {
    name: "model.safetensors", bytes, sha256, format: "safetensors", quant: null,
    primary: true, url: "https://example.invalid/model.safetensors", needs_key: false, installed: null,
  };
  const version: Version = {
    id: "v1", name: "v1", base: null, family: null, published: null, access: { kind: "open" },
    triggers: [], files: [file], examples: [], installed: null,
  };
  const entry: Entry = {
    source: "hf", id: "owner/model", name: "Public model", author: null, kind: "checkpoint", sub_kind: null,
    base: null, family: null, adult_level: 0, cover: null, downloads: null, likes: null, updated: null,
    access: { kind: "open" }, url: "https://example.invalid/model", installed: null, description: null,
    licence: { name: null, url: null, commercial: null, derivatives: null, credit_required: null },
    versions: [version],
  };
  const enqueue = vi.fn();
  const onClose = vi.fn();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  useAssets.setState({ enqueue });
  act(() => root.render(createElement(InstallSheet, { entry, version, file, free: 100, families: [], onClose })));

  const dialog = host.querySelector('[role="dialog"]');
  const startLabel = bytes > 0 ? "models.install.start" : "setup.downloadOne";
  const start = Array.from(dialog!.querySelectorAll("button")).find((button) => button.textContent === startLabel);
  expect(start?.disabled).toBe(true);
  expect(dialog?.textContent).toContain("models.install.unverified");
  expect(dialog?.textContent).not.toContain("models.needsKey");

  act(() => start!.click());
  expect(enqueue).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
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
    expect(document.activeElement).toBe(cancel);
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

it.each([["row", 200], ["queue", 200], ["queue", 409]] as const)("keeps the successor active after a stale %s confirmation and checks a fresh stop with HTTP %i", async (scope, status) => {
  const target: DownloadJob = {
    id: "target-download", ids: ["catalog:hf:owner/target:v1:target.gguf"], label: "Target weights",
    status: "downloading", phase: "download", downloaded: 4, total: 10,
    speedBps: 0, waitingS: 0, parts: [], startedAt: 0, updatedAt: 0,
  };
  const next: DownloadJob = {
    ...target, id: "next-download", ids: ["catalog:hf:owner/next:v1:next.gguf"], label: "Next weights", downloaded: 2,
  };
  const waiting = [{
    ask: { source: "hf", entry: "owner/model", version: "v1", file: "later.gguf", adult: false, accept_unverified: false },
    name: "Later weights", bytes: 10, url: null, problem: null, ran: false, part: 0, old: [], then: "ask",
  }] satisfies ReturnType<typeof useAssets.getState>["waiting"];
  const requests: { path: string; method: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit) => {
    const body: unknown = typeof options.body === "string" ? JSON.parse(options.body) : null;
    requests.push({ path: new URL(path).pathname, method: options.method ?? "GET", body });
    return status === 200 ? Response.json({ paused: true })
      : Response.json({ code: "cancel_refused", detail: "The next download is saving model information" }, { status });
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
  if (status === 409) {
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("The next download is saving model information");
    expect(host.querySelector(".md-bar-rows > li")?.textContent).toContain("Next weights");
    expect(useAssets.getState().job).toEqual(next);
    expect(remove()?.disabled).toBe(false);
  }
});

it("only cancels waiting downloads visible when the batch confirmation opened", async () => {
  const active: DownloadJob = {
    id: "visible-job", ids: ["catalog:hf:owner/first:v1:first.gguf"], label: "First weights",
    status: "downloading", phase: "download", downloaded: 4, total: 10,
    speedBps: 0, waitingS: 0, parts: [], startedAt: 0, updatedAt: 0,
  };
  const waiting = [{
    ask: { source: "hf", entry: "owner/second", version: "v1", file: "second.gguf", adult: false, accept_unverified: false },
    name: "Second weights", bytes: 10, url: null, problem: null, ran: false, part: 0, old: [], then: "ask",
  }] satisfies ReturnType<typeof useAssets.getState>["waiting"];
  const later = { ...waiting[0], name: "Later weights", ask: { ...waiting[0].ask, file: "later.gguf" } };
  const requests: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_path: string, options: RequestInit) => {
    requests.push(JSON.parse(String(options.body)));
    return Response.json({ paused: true });
  }));
  useAssets.setState({ job: active, waiting, cancelled: [], drive: vi.fn(async () => {}) });
  act(() => root.render(createElement(DownloadsBar, { install })));

  const trigger = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "models.bar.cancelQueue")!;
  act(() => trigger.click());
  act(() => useAssets.setState({ waiting: [...waiting, later] }));
  const confirm = host.querySelector('[role="alertdialog"]')!.querySelectorAll("button")[1];
  await act(async () => { confirm.click(); });

  expect(requests).toEqual([{ expectedJobId: active.id }]);
  expect(useAssets.getState().waiting).toEqual([later]);
  expect(useAssets.getState().cancelled.map((item) => item.name)).toContain("Second weights");
  expect(useAssets.getState().cancelled.map((item) => item.name)).not.toContain("Later weights");
});

it("binds a successful stop to its ID when the next download has the same name", async () => {
  const first: DownloadJob = {
    id: "first-copy", ids: ["first-weights"], label: "Model weights",
    status: "downloading", phase: "download", downloaded: 4, total: 10,
    speedBps: 0, waitingS: 0, parts: [], startedAt: 0, updatedAt: 0,
  };
  const next = { ...first, id: "second-copy", ids: ["second-weights"], downloaded: 7 };
  const requests: { path: string; method: string; body: unknown }[] = [];
  const acknowledgement = deferredResponse();
  vi.stubGlobal("fetch", vi.fn((path: string, options: RequestInit) => {
    const body: unknown = typeof options.body === "string" ? JSON.parse(options.body) : null;
    requests.push({ path: new URL(path).pathname, method: options.method ?? "GET", body });
    return acknowledgement.promise;
  }));
  useAssets.setState({ job: first, drive: vi.fn(async () => {}) });
  act(() => root.render(createElement(DownloadsBar, { install })));

  const remove = () => host.querySelector<HTMLButtonElement>('button[aria-label="models.bar.drop"]');
  const dialog = () => host.querySelector('[role="alertdialog"]');
  const firstRemove = remove()!;
  act(() => firstRemove.click());
  act(() => dialog()!.querySelectorAll("button")[1].click());
  expect(dialog()).toBeNull();
  expect(requests).toEqual([{ path: "/setup/cancel", method: "POST", body: { expectedJobId: first.id } }]);

  act(() => useAssets.setState({ job: next }));
  expect(firstRemove.isConnected).toBe(false);
  expect(remove()?.disabled).toBe(true);
  await act(async () => { acknowledgement.resolve(Response.json({ paused: true })); });
  expect(useAssets.getState().job).toEqual(next);
  expect(host.querySelector(".md-bar-rows > li")?.textContent).toContain("Model weights");
  expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("70");
  expect(remove()?.disabled).toBe(false);

  act(() => remove()!.click());
  const dismiss = dialog()!.querySelectorAll("button")[0];
  act(() => dismiss.click());
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(remove());
  expect(requests).toEqual([{ path: "/setup/cancel", method: "POST", body: { expectedJobId: first.id } }]);
});

it("keeps the confirmed pause after an older failed status arrives and resyncs a busy resume", async () => {
  vi.useFakeTimers();
  const first: DownloadJob = {
    id: "first-job", ids: ["first-weights"], label: "First weights",
    status: "downloading", phase: "download", downloaded: 4, total: 10,
    speedBps: 0, waitingS: 0, parts: [], startedAt: 1, updatedAt: 1,
  };
  const paused = { ...first, status: "paused" };
  const failed = { ...first, status: "failed", errorCode: "http_status", error: "Old upstream failure" };
  const next = { ...first, id: "next-job", ids: ["next-weights"], label: "Next weights", downloaded: 7 };
  const lateFailure = deferredResponse();
  const busyStatus = deferredResponse();
  const posts: { path: string; body: unknown }[] = [];
  let statusReads = 0;
  let busy = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/setup/status") {
      statusReads++;
      if (statusReads === 1) return Response.json({ active: first });
      if (statusReads === 2) return lateFailure.promise;
      if (busy) return busyStatus.promise;
      return Response.json({ active: paused });
    }
    const body: unknown = typeof options.body === "string" ? JSON.parse(options.body) : null;
    posts.push({ path, body });
    if (path === "/setup/cancel") return Response.json({ paused: true });
    if (path === "/setup/download") {
      busy = true;
      return Response.json({ code: "busy", detail: "Already downloading" }, { status: 409 });
    }
    throw new Error("Unexpected fixture request: " + path);
  }));
  const settled = vi.fn();
  function ModelsDownloads() {
    const settings = useModelInstall(settled);
    useEffect(() => {
      if (settings.status) useAssets.getState().seen(settings.status.active);
    }, [settings.status]);
    return createElement(DownloadsBar, { install: settings });
  }
  await act(async () => { root.render(createElement(ModelsDownloads)); });
  const button = (key: string) => Array.from(host.querySelectorAll("button")).find((item) => item.textContent === key);
  const busyAlert = () => Array.from(host.querySelectorAll('[role="alert"]')).find((item) => item.textContent?.includes("downloads.errBusy"));

  await act(async () => { button("downloads.pause")!.click(); });
  expect(button("downloads.resume")).toBeDefined();

  await act(async () => { lateFailure.resolve(Response.json({ active: failed })); });
  expect(host.textContent).not.toContain("Old upstream failure");
  expect(button("downloads.resume")).toBeDefined();
  expect(posts).toEqual([{ path: "/setup/cancel", body: { expectedJobId: first.id } }]);
  expect(settled).toHaveBeenCalledTimes(1);
  expect(settled.mock.calls[0][0]).toEqual(paused);

  const readsBeforeResume = statusReads;
  await act(async () => { button("downloads.resume")!.click(); });
  expect(busyAlert()).toBeDefined();
  expect(statusReads).toBe(readsBeforeResume + 1);
  expect(host.textContent).toContain("First weights");
  await act(async () => { busyStatus.resolve(Response.json({ active: next })); });
  expect(host.textContent).toContain("Next weights");
  expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("70");
  expect(busyAlert()).toBeDefined();
  expect(posts).toEqual([
    { path: "/setup/cancel", body: { expectedJobId: first.id } },
    { path: "/setup/download", body: { ids: first.ids } },
  ]);
});
