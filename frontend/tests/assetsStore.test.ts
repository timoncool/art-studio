import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelInstall } from "../src/components/create/useModelInstall";
import type { DownloadJob } from "../src/lib/api";
import { CatalogFailure, type Asset, type FileAsk } from "../src/lib/catalog";
import { fileJobId, UNDO_MS } from "../src/components/models/modelsLogic";
import en from "../src/locales/en.json";

const install = vi.fn();
const deleteAsset = vi.fn();
const assets = vi.fn();
const scan = vi.fn();
vi.mock("../src/lib/catalogClient", () => ({ catalog: { install: (ask: FileAsk) => install(ask), deleteAsset: (id: string, keepalive: boolean) => deleteAsset(id, keepalive), assets: () => assets(), scan: () => scan() } }));
const setupStatus = vi.fn();
const setupCancel = vi.fn();
const setupDownload = vi.fn();
vi.mock("../src/lib/api", async (original) => ({
  ...await original<typeof import("../src/lib/api")>(),
  api: { setupStatus: () => setupStatus(), setupCancel: (expected: string) => setupCancel(expected), setupDownload: (ids: string[]) => setupDownload(ids) },
}));

const { useAssets, LOST } = await import("../src/components/models/assetsStore");
const { default: DownloadsBar } = await import("../src/components/models/DownloadsBar");

const ask = (file: string): FileAsk => ({ source: "civitai", entry: "5", version: "9", file, adult: false, accept_unverified: false });
const job = (status: DownloadJob["status"]) => ({ id: "j1", ids: ["x"], status }) as DownloadJob;
const fileJob = (id: string, file: string, status: DownloadJob["status"], patch: Partial<DownloadJob> = {}) =>
  ({ id, ids: [`catalog:civitai:5:9:${file}`], status, label: null, total: 100, downloaded: 0, errorCode: null, error: null, ...patch }) as DownloadJob;
const QUEUE_KEY = "art-studio:models-queue";
const asset = (id: string) => ({ id, name: id, bytes: 10 }) as Asset;

beforeEach(() => {
  vi.useFakeTimers();
  install.mockReset();
  deleteAsset.mockReset();
  assets.mockReset();
  assets.mockResolvedValue([]);
  setupCancel.mockReset();
  setupDownload.mockReset();
  setupStatus.mockReset();
  setupStatus.mockResolvedValue({ active: job("downloading") });
  scan.mockReset();
  localStorage.clear();
  useAssets.setState({ assets: [], waiting: [], cancelled: [], movedJob: null, staged: [], placed: {}, aside: null, flying: null, flyingJob: null, metadataRetries: [], cancelling: false, cancelProblem: null, finished: [], earlier: [], job: null, deleteProblem: null, asking: null, opened: null, starts: 0, chosen: [], anchor: null, several: false, driveProblem: null, phase: "idle", problem: null, scanning: false });
  // With nothing to follow this only forgets the timer of the test before, which the fake clock dropped.
  void useAssets.getState().drive();
});

describe("the queue runs by itself, whatever screen is shown", () => {
  it("asks the downloader's state while a file waits and starts the file when the downloader is free", async () => {
    install.mockResolvedValue({ download: job("downloading"), file: "f" });
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(setupStatus).toHaveBeenCalledTimes(1);
    expect(install).not.toHaveBeenCalled();
    setupStatus.mockResolvedValue({ active: job("completed") });
    await vi.advanceTimersByTimeAsync(2000);
    expect(install).toHaveBeenCalledWith(ask("a.safetensors"));
    expect(useAssets.getState().starts).toBe(1);
    expect(useAssets.getState().waiting).toEqual([]);
    setupStatus.mockResolvedValue({ active: fileJob("d1", "a.safetensors", "completed") });
    await vi.advanceTimersByTimeAsync(2000);
    const asked = setupStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(setupStatus).toHaveBeenCalledTimes(asked);
  });

  it("asks again after the state could not be read, and stops asking at a refusal a person has to answer", async () => {
    setupStatus.mockRejectedValueOnce(new Error("offline"));
    setupStatus.mockResolvedValue({ active: null });
    install.mockRejectedValue(new CatalogFailure("gated", "Accept the terms on the page", { url: "https://huggingface.co/x/y" }));
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(install).not.toHaveBeenCalled();
    expect(useAssets.getState().driveProblem).toBe("offline");
    await vi.advanceTimersByTimeAsync(2000);
    expect(useAssets.getState().driveProblem).toBeNull();
    expect(useAssets.getState().waiting[0].problem).toMatchObject({ code: "gated", url: "https://huggingface.co/x/y" });
    const asked = setupStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(setupStatus).toHaveBeenCalledTimes(asked);
  });

  it("forgets why the state was not read once nothing waits for it", async () => {
    setupStatus.mockRejectedValue(new Error("offline"));
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(useAssets.getState().driveProblem).toBe("offline");
    useAssets.getState().drop(ask("a.safetensors"));
    expect(useAssets.getState().driveProblem).toBeNull();
  });

  it("starts again every file the service refused", async () => {
    setupStatus.mockResolvedValue({ active: null });
    install.mockRejectedValue(new CatalogFailure("disk_space", "No room", {}));
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(useAssets.getState().waiting[0].problem?.code).toBe("disk_space");
    install.mockResolvedValue({ download: job("downloading"), file: "f" });
    useAssets.getState().retryFailed();
    await vi.advanceTimersByTimeAsync(0);
    expect(useAssets.getState().waiting).toEqual([]);
    expect(useAssets.getState().starts).toBe(1);
  });
});

describe("the queue of installs", () => {
  it("keeps the files waiting while a download runs or is stopped", async () => {
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null);
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null);
    expect(useAssets.getState().waiting).toHaveLength(1);
    for (const status of ["downloading", "paused", "interrupted", "failed"] as const) expect(await useAssets.getState().pump(job(status))).toBe(false);
    expect(install).not.toHaveBeenCalled();
  });

  it("hands the first waiting file to a free downloader and remembers where the file goes", async () => {
    install.mockResolvedValue({ download: job("downloading"), file: "models/lora/krea2-raw/a.safetensors" });
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null);
    useAssets.getState().enqueue(ask("b.safetensors"), "B", 50, null);
    expect(await useAssets.getState().pump(job("completed"))).toBe(true);
    expect(install).toHaveBeenCalledWith(ask("a.safetensors"));
    expect(useAssets.getState().waiting.map((one) => one.name)).toEqual(["B"]);
    expect(useAssets.getState().placed["catalog:civitai:5:9:a.safetensors"]).toBe("models/lora/krea2-raw/a.safetensors");
  });

  it("starts the next file once a stopped download was set aside", async () => {
    install.mockResolvedValue({ download: job("downloading"), file: "f" });
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null);
    useAssets.getState().setAside("j1");
    expect(await useAssets.getState().pump(job("failed"))).toBe(true);
  });

  it("reads the library again when the file was there already", async () => {
    install.mockResolvedValue({ installed: "asset-1" });
    assets.mockResolvedValue([asset("asset-1")]);
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null);
    expect(await useAssets.getState().pump(null)).toBe(false);
    expect(useAssets.getState().waiting).toEqual([]);
    expect(useAssets.getState().assets.map((one) => one.id)).toEqual(["asset-1"]);
  });

  it("keeps a refused file in the queue with the refusal, and does not start it again by itself", async () => {
    install.mockRejectedValue(new CatalogFailure("key_required", "The site wants a key", { source: "civitai" }));
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null);
    expect(await useAssets.getState().pump(null)).toBe(false);
    expect(useAssets.getState().waiting[0].problem).toMatchObject({ code: "key_required", keyOf: "civitai" });
    await useAssets.getState().pump(null);
    expect(install).toHaveBeenCalledTimes(1);
    useAssets.getState().retry(ask("a.safetensors"));
    await useAssets.getState().pump(null);
    expect(install).toHaveBeenCalledTimes(2);
  });

  it("keeps a verified request refused without asking for an unchecked transfer", async () => {
    const request = ask("unstated.safetensors");
    const url = "https://civitai.com/models/5";
    install.mockRejectedValue(new CatalogFailure("unverified_file", "No valid SHA-256", { missing: ["sha256"] }));
    useAssets.getState().enqueue(request, "Unstated", 100, url);
    expect(await useAssets.getState().pump(null)).toBe(false);
    expect(install).toHaveBeenCalledExactlyOnceWith(request);
    expect(useAssets.getState().waiting[0].problem).toMatchObject({ code: "unverified_file", url });
    expect(useAssets.getState()).toMatchObject({ flying: null, finished: [], assets: [] });
  });

  it("lets a file wait on when another download took the downloader first", async () => {
    install.mockRejectedValue(new CatalogFailure("busy", "A download is already running", {}));
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null);
    await useAssets.getState().pump(null);
    expect(useAssets.getState().waiting[0].problem).toBeNull();
  });
});

describe("a download that failed while it ran", () => {
  const refusal = { code: "http_status", text: "403 Forbidden", seconds: null, keyOf: null };

  it("becomes a row of the queue with the reason, and the file behind it starts", async () => {
    setupStatus.mockResolvedValue({ active: null });
    install.mockResolvedValueOnce({ download: fileJob("r1", "a.safetensors", "downloading"), file: "f" });
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, "https://site/5");
    useAssets.getState().enqueue(ask("b.safetensors"), "B", 50, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(install).toHaveBeenCalledTimes(1);
    setupStatus.mockResolvedValue({ active: fileJob("r1", "a.safetensors", "failed", { errorCode: "http_status", error: "403 Forbidden", downloaded: 40 }) });
    install.mockResolvedValueOnce({ download: fileJob("r2", "b.safetensors", "downloading"), file: "g" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(install).toHaveBeenLastCalledWith(ask("b.safetensors"));
    expect(useAssets.getState().waiting).toEqual([{ ask: ask("a.safetensors"), name: "A", bytes: 100, url: "https://site/5", ran: true, part: 40, old: [], then: "ask", problem: { ...refusal, url: "https://site/5" } }]);
  });

  it("is counted with the refused files, and Retry the failed starts every one of them again", async () => {
    setupStatus.mockResolvedValue({ active: fileJob("s2", "d.safetensors", "failed", { errorCode: "network", error: "reset" }) });
    useAssets.getState().seen(fileJob("s1", "c.safetensors", "failed", { errorCode: "http_status", error: "403 Forbidden", label: "C" }));
    useAssets.getState().seen(fileJob("s2", "d.safetensors", "failed", { errorCode: "network", error: "reset", label: "D" }));
    expect(useAssets.getState().waiting.filter((one) => one.problem).map((one) => [one.name, one.problem?.code, one.ran])).toEqual([["C", "http_status", true], ["D", "network", true]]);
    install.mockResolvedValue({ download: fileJob("s3", "c.safetensors", "downloading"), file: "f" });
    useAssets.getState().retryFailed();
    await vi.advanceTimersByTimeAsync(0);
    expect(install).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledWith(ask("c.safetensors"));
    expect(useAssets.getState().waiting).toEqual([{ ask: ask("d.safetensors"), name: "D", bytes: 100, url: null, ran: false, part: 0, old: [], then: "ask", problem: null }]);
  });

  it("is made a row once: reading the state again adds none, and a row a person removed stays removed", () => {
    const failed = fileJob("t1", "a.safetensors", "failed", { errorCode: "network", error: "reset" });
    useAssets.getState().seen(failed);
    useAssets.getState().seen(failed);
    expect(useAssets.getState().waiting).toHaveLength(1);
    useAssets.getState().drop(ask("a.safetensors"));
    useAssets.getState().seen(failed);
    expect(useAssets.getState().waiting).toEqual([]);
  });

  it("takes the place of the row of the same file when that file waits again", () => {
    useAssets.setState({ waiting: [{ ask: ask("a.safetensors"), name: "A", bytes: 100, url: null, problem: null, ran: false, part: 0, old: [], then: "ask" }] });
    useAssets.getState().seen(fileJob("u1", "a.safetensors", "failed", { errorCode: "network", error: "reset" }));
    expect(useAssets.getState().waiting.map((one) => [one.name, one.ran])).toEqual([["A", true]]);
  });

  it("leaves a failed download of the program's parts to its own row", () => {
    useAssets.getState().seen({ ...job("failed"), id: "v1", label: null, total: 1, errorCode: "network", error: "reset" } as DownloadJob);
    expect(useAssets.getState().waiting).toEqual([]);
  });
});

describe("the queue across a restart of the window", () => {
  it("is kept as it changes, with the rows that need a person", () => {
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, "https://site/5");
    useAssets.getState().seen(fileJob("w1", "b.safetensors", "failed", { errorCode: "network", error: "reset", label: "B" }));
    const kept = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "null") as { waiting: { name: string; ran: boolean }[]; moved: string };
    expect(kept.waiting.map((one) => [one.name, one.ran])).toEqual([["A", false], ["B", true]]);
    expect(kept.moved).toBe("w1");
    useAssets.getState().drop(ask("a.safetensors"));
    expect((JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "null") as { waiting: unknown[] }).waiting).toHaveLength(1);
  });

  it("comes back when the window starts again, runs on, and does not bring back the row of a failed download a person removed", async () => {
    const row = { ask: ask("a.safetensors"), name: "A", bytes: 100, url: null, problem: null, ran: false, part: 0, old: [], then: "ask" };
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ waiting: [row, "rubbish"], moved: "x1" }));
    let answer: (status: unknown) => void = () => undefined;
    setupStatus.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    install.mockResolvedValue({ download: fileJob("x2", "a.safetensors", "downloading"), file: "f" });
    vi.resetModules();
    const fresh = await import("../src/components/models/assetsStore");
    expect(fresh.useAssets.getState().waiting).toEqual([row]);
    expect(setupStatus).toHaveBeenCalledTimes(1);
    answer({ active: fileJob("x1", "b.safetensors", "failed", { errorCode: "network", error: "reset" }) });
    await vi.advanceTimersByTimeAsync(0);
    expect(install).toHaveBeenCalledWith(ask("a.safetensors"));
    expect(fresh.useAssets.getState().waiting).toEqual([]);
  });

  it("starts empty and says why when what was kept cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    localStorage.setItem(QUEUE_KEY, "{not json");
    vi.resetModules();
    const fresh = await import("../src/components/models/assetsStore");
    expect(fresh.useAssets.getState().waiting).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("a download that ended", () => {
  const origin = (file: string) => ({ source: "civitai", entry: "5", version: "9", file, url: "u" });
  const made = (id: string, file: string, verified = true) => ({ id, name: id, bytes: 10, file: `models/lora/${file}`, origin: origin(file), verified }) as Asset;

  it("is followed to its end with nothing else waiting, and stays in the bar as a finished row with its place", async () => {
    setupStatus.mockResolvedValue({ active: null });
    install.mockResolvedValue({ download: fileJob("e1", "a.safetensors", "downloading"), file: "models/lora/a.safetensors" });
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(useAssets.getState().waiting).toEqual([]);
    expect(useAssets.getState().flying?.name).toBe("A");
    setupStatus.mockResolvedValue({ active: fileJob("e1", "a.safetensors", "downloading", { downloaded: 60 }) });
    await vi.advanceTimersByTimeAsync(2000);
    expect(useAssets.getState().job).toMatchObject({ id: "e1", downloaded: 60 });
    expect(useAssets.getState().finished).toEqual([]);
    assets.mockResolvedValue([made("new", "a.safetensors")]);
    setupStatus.mockResolvedValue({ active: fileJob("e1", "a.safetensors", "completed") });
    await vi.advanceTimersByTimeAsync(2000);
    expect(useAssets.getState().flying).toBeNull();
    expect(useAssets.getState().finished).toEqual([{ ask: { source: "civitai", entry: "5", version: "9", file: "a.safetensors" }, name: "A", bytes: 100, path: "models/lora/a.safetensors", old: [], then: "ask" }]);
    expect(useAssets.getState().earlier).toEqual(["civitai:5:9"]);
    expect(useAssets.getState().assets.map((one) => one.id)).toEqual(["new"]);
    const kept = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "null") as { finished: { name: string }[]; flying: unknown };
    expect(kept.finished.map((one) => one.name)).toEqual(["A"]);
    expect(kept.flying).toBeNull();
    useAssets.getState().seen(fileJob("e1", "a.safetensors", "completed"));
    expect(useAssets.getState().finished).toHaveLength(1);
  });

  it("gives the result of a batch: what was downloaded stays next to what failed, until it is cleared", async () => {
    useAssets.getState().seen(fileJob("f1", "a.safetensors", "completed", { label: "A" }));
    useAssets.getState().seen(fileJob("f2", "b.safetensors", "failed", { label: "B", errorCode: "network", error: "reset" }));
    useAssets.getState().seen(fileJob("f3", "c.safetensors", "completed", { label: "C" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(useAssets.getState().finished.map((one) => one.name)).toEqual(["A", "C"]);
    expect(useAssets.getState().waiting.filter((one) => one.problem).map((one) => one.name)).toEqual(["B"]);
    useAssets.getState().dropFinished(origin("a.safetensors"));
    expect(useAssets.getState().finished.map((one) => one.name)).toEqual(["C"]);
    useAssets.getState().clearFinished();
    expect(useAssets.getState().finished).toEqual([]);
    expect(useAssets.getState().waiting).toHaveLength(1);
  });

  it("makes a finished row of a file that was in the library already", async () => {
    install.mockResolvedValue({ installed: "asset-1" });
    const local = { ...asset("asset-1"), file: "models/lora/have.safetensors", sha256: "a".repeat(64), origin: null };
    assets.mockResolvedValue([made("older", "a.safetensors"), local]);
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null, ["asset-1"], "bin");
    expect(await useAssets.getState().pump(null)).toBe(false);
    expect(useAssets.getState().finished.map((one) => [one.name, one.path])).toEqual([["A", "models/lora/have.safetensors"]]);
    expect(useAssets.getState().flying).toBeNull();
    expect(useAssets.getState().assets[1].sha256).toBe(local.sha256);
    expect(useAssets.getState().staged).toEqual([]);
  });

  it("sends the old file to the bin only when a person chose so and the new file is in the library, with Undo", async () => {
    setupStatus.mockResolvedValue({ active: null });
    install.mockResolvedValue({ download: fileJob("g1", "a.safetensors", "downloading"), file: "f" });
    useAssets.setState({ assets: [asset("old")], phase: "ready" });
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null, ["old"], "bin");
    await vi.advanceTimersByTimeAsync(0);
    assets.mockResolvedValue([asset("old"), asset("unselected"), made("new", "a.safetensors")]);
    setupStatus.mockResolvedValue({ active: fileJob("g1", "a.safetensors", "completed") });
    await vi.advanceTimersByTimeAsync(2000);
    expect(useAssets.getState().staged.map((one) => one.asset.id)).toEqual(["old"]);
    expect(useAssets.getState().finished[0].old).toEqual([]);
    expect(deleteAsset).not.toHaveBeenCalled();
    useAssets.getState().undo(["old"]);
    await vi.advanceTimersByTimeAsync(UNDO_MS + 1000);
    expect(deleteAsset).not.toHaveBeenCalled();
  });

  it.each([
    { result: "unverified", verified: false, acceptUnverified: false },
    { result: "unchecked request", verified: true, acceptUnverified: true },
    { result: "missing", verified: null, acceptUnverified: false },
    { result: "failed", verified: true, acceptUnverified: false },
  ])("does not stage a persisted replacement without a verified result ($result)", async ({ result, verified, acceptUnverified }) => {
    const file = "a.safetensors";
    const active = fileJob(`replacement-${result}`, file, "downloading");
    setupStatus.mockResolvedValue({ active: null });
    install.mockResolvedValue({ download: active, file: "f" });
    useAssets.getState().enqueue({ ...ask(file), accept_unverified: acceptUnverified }, "A", 100, null, ["old"], "bin");
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.parse(localStorage.getItem(QUEUE_KEY)!).flying).toMatchObject({
      ask: { accept_unverified: acceptUnverified }, old: ["old"], then: "bin",
    });

    assets.mockResolvedValue(verified === null ? [asset("old")] : [asset("old"), made("new", file, verified)]);
    const ended = result === "failed"
      ? fileJob(active.id, file, "failed", { errorCode: "network", error: "reset" })
      : fileJob(active.id, file, "completed");
    setupStatus.mockResolvedValue({ active: ended });
    vi.resetModules();
    const { useAssets: restored } = await import("../src/components/models/assetsStore");
    await vi.advanceTimersByTimeAsync(0);
    expect(restored.getState().flying).toBeNull();
    expect(restored.getState().staged).toEqual([]);
    if (result === "failed") {
      expect(restored.getState().finished).toEqual([]);
      expect(restored.getState().waiting[0].problem?.code).toBe("network");
    } else {
      expect(restored.getState().finished).toMatchObject([{ old: [] }]);
    }
    expect(deleteAsset).not.toHaveBeenCalled();
  });

  it("does not automatically retire the old file when a person was to be asked", async () => {
    useAssets.setState({ waiting: [], flying: { ask: ask("c.safetensors"), name: "C", bytes: 100, url: null, problem: null, ran: false, part: 0, old: ["old"], then: "ask" } });
    assets.mockResolvedValue([asset("old"), made("new", "c.safetensors")]);
    useAssets.getState().seen(fileJob("h3", "c.safetensors", "completed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(useAssets.getState().staged).toEqual([]);
    expect(useAssets.getState().finished[0].old).toEqual(["old"]);
    useAssets.getState().answerOld(origin("c.safetensors"), false);
    expect(useAssets.getState().finished[0].old).toEqual([]);
    expect(useAssets.getState().staged).toEqual([]);
  });

  it("asks nothing about the old file a person chose to keep, and bins it from the row when asked there", async () => {
    useAssets.setState({ assets: [asset("old")], phase: "ready", flying: { ask: ask("a.safetensors"), name: "A", bytes: 100, url: null, problem: null, ran: false, part: 0, old: ["old"], then: "keep" } });
    assets.mockResolvedValue([asset("old"), made("new", "a.safetensors")]);
    useAssets.getState().seen(fileJob("k1", "a.safetensors", "completed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(useAssets.getState().finished[0].old).toEqual([]);
    useAssets.setState({ assets: [asset("old"), made("new", "b.safetensors")] });
    useAssets.setState({ finished: [{ ask: origin("b.safetensors"), name: "B", bytes: 1, path: null, old: ["old"], then: "ask" }] });
    useAssets.getState().answerOld(origin("b.safetensors"), true);
    expect(useAssets.getState().staged.map((one) => one.asset.id)).toEqual(["old"]);
    expect(useAssets.getState().finished[0].old).toEqual([]);
  });

  it("says so when the downloader no longer has the file it was given, and calls it downloaded only when the library has it", async () => {
    setupStatus.mockResolvedValue({ active: null });
    useAssets.setState({ flying: { ask: ask("a.safetensors"), name: "A", bytes: 100, url: null, problem: null, ran: false, part: 0, old: [], then: "ask" } });
    await useAssets.getState().drive();
    await vi.advanceTimersByTimeAsync(0);
    expect(useAssets.getState().flying).toBeNull();
    expect(useAssets.getState().finished).toEqual([]);
    expect(useAssets.getState().waiting.map((one) => [one.name, one.problem?.code, one.ran])).toEqual([["A", LOST, true]]);

    useAssets.setState({ waiting: [], flying: { ask: ask("b.safetensors"), name: "B", bytes: 100, url: null, problem: null, ran: false, part: 0, old: [], then: "ask" } });
    assets.mockResolvedValue([made("new", "b.safetensors")]);
    await useAssets.getState().drive();
    await vi.advanceTimersByTimeAsync(0);
    expect(useAssets.getState().waiting).toEqual([]);
    expect(useAssets.getState().finished.map((one) => [one.name, one.path])).toEqual([["B", "models/lora/b.safetensors"]]);
  });

  it("does not take the file in flight for gone on a reading that is not the queue's own", () => {
    useAssets.setState({ flying: { ask: ask("a.safetensors"), name: "A", bytes: 100, url: null, problem: null, ran: false, part: 0, old: [], then: "ask" } });
    useAssets.getState().seen(null);
    useAssets.getState().seen(job("completed"));
    expect(useAssets.getState().flying?.name).toBe("A");
  });

  it("reads the downloader when the window starts with nothing waiting, and follows a download stopped behind it until it is over", async () => {
    setupStatus.mockResolvedValue({ active: { ...job("interrupted"), id: "z1", total: 10, downloaded: 4 } });
    vi.resetModules();
    const fresh = await import("../src/components/models/assetsStore");
    await vi.advanceTimersByTimeAsync(0);
    expect(setupStatus).toHaveBeenCalledTimes(1);
    expect(fresh.useAssets.getState().job).toMatchObject({ id: "z1", status: "interrupted" });
    setupStatus.mockResolvedValue({ active: { ...job("downloading"), id: "z1", total: 10, downloaded: 8 } });
    await vi.advanceTimersByTimeAsync(2000);
    expect(fresh.useAssets.getState().job).toMatchObject({ status: "downloading", downloaded: 8 });
    setupStatus.mockResolvedValue({ active: { ...job("completed"), id: "z1", total: 10, downloaded: 10 } });
    await vi.advanceTimersByTimeAsync(2000);
    expect(fresh.useAssets.getState().job).toMatchObject({ status: "completed" });
    const asked = setupStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(setupStatus).toHaveBeenCalledTimes(asked);
  });

  it("follows a download it learnt of from another reading, so the frame's mark does not stay on a download that ended", async () => {
    setupStatus.mockResolvedValue({ active: job("completed") });
    useAssets.getState().seen({ ...job("downloading"), total: 10, downloaded: 1 } as DownloadJob);
    expect(setupStatus).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(setupStatus).toHaveBeenCalledTimes(1);
    expect(useAssets.getState().job?.status).toBe("completed");
    await vi.advanceTimersByTimeAsync(10000);
    expect(setupStatus).toHaveBeenCalledTimes(1);
  });

  it("starts the files behind a download of the queue that a person set aside, and stops reading once nothing waits", async () => {
    setupStatus.mockResolvedValue({ active: null });
    install.mockResolvedValueOnce({ download: fileJob("q1", "a.safetensors", "downloading"), file: "f" });
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100, null);
    await vi.advanceTimersByTimeAsync(0);
    setupStatus.mockResolvedValue({ active: fileJob("q1", "a.safetensors", "paused", { downloaded: 30 }) });
    useAssets.getState().enqueue(ask("b.safetensors"), "B", 50, null);
    await vi.advanceTimersByTimeAsync(2000);
    expect(install).toHaveBeenCalledTimes(1);
    install.mockResolvedValueOnce({ download: fileJob("q2", "b.safetensors", "downloading"), file: "g" });
    useAssets.getState().setAside("q1");
    await vi.advanceTimersByTimeAsync(0);
    expect(install).toHaveBeenLastCalledWith(ask("b.safetensors"));
    expect(useAssets.getState().flying?.name).toBe("B");
    assets.mockResolvedValue([made("new", "b.safetensors")]);
    setupStatus.mockResolvedValue({ active: fileJob("q2", "b.safetensors", "completed") });
    await vi.advanceTimersByTimeAsync(2000);
    expect(useAssets.getState().finished.map((one) => one.name)).toEqual(["B"]);
    expect(useAssets.getState().waiting).toEqual([]);
    const asked = setupStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(setupStatus).toHaveBeenCalledTimes(asked);
  });
});

describe("cancelling a batch", () => {
  it.each(["stopped", "refused", "replaced"])("keeps focus in the mixed download panel when the stop is %s", async (outcome) => {
    const state = useAssets.getState();
    const active = fileJob(`setup-batch-${outcome}`, "model-a", "downloading", {
      ids: ["model-a-q8_0"], downloaded: 20, phase: "download", speedBps: 0, waitingS: 0, parts: [],
    });
    setupStatus.mockResolvedValue({ active });
    state.seen(active);
    state.enqueue(ask("b.safetensors"), "B", 100, null);
    await vi.advanceTimersByTimeAsync(0);
    const waiting = useAssets.getState().waiting;
    const modelInstall: ModelInstall = {
      status: null, downloading: false, asking: null, error: null, statusError: null,
      clearError: vi.fn(), reload: vi.fn(), ask: vi.fn(), start: vi.fn(), pause: vi.fn(), view: vi.fn(),
    };
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: en } } });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const mount = document.body.appendChild(document.createElement("div"));
    const root = createRoot(mount);
    try {
      act(() => root.render(createElement(I18nextProvider, { i18n }, createElement(DownloadsBar, { install: modelInstall }))));
      const label = i18n.t("models.bar.cancelQueue", { count: 2 });
      const trigger = Array.from(mount.querySelectorAll("button")).find((button) => button.textContent === label);
      const heading = mount.querySelector("h2");
      expect(heading?.textContent).toBe(en.models.bar.title);
      if (!trigger) throw new Error(`Missing batch cancellation button: ${label}`);
      trigger.focus();
      act(() => trigger.click());
      expect(document.activeElement?.textContent).toBe(en.common.cancel);
      act(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      expect(document.activeElement).toBe(trigger);

      act(() => trigger.click());
      const replacement = { ...active, id: "setup-replacement" };
      if (outcome === "replaced") act(() => state.seen(replacement));
      setupCancel.mockResolvedValueOnce({ paused: outcome === "stopped" });
      const confirm = mount.querySelector('[role="alertdialog"]')!.querySelectorAll("button")[1];
      expect(confirm.textContent).toBe(label);
      act(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true })));
      expect(document.activeElement).toBe(confirm);
      await act(async () => { confirm.click(); });
      expect(mount.querySelector('[role="alertdialog"]')).toBeNull();
      expect(document.activeElement).toBe(heading);

      if (outcome === "replaced") {
        expect(setupCancel).not.toHaveBeenCalled();
        expect(useAssets.getState().job).toEqual(replacement);
        expect(useAssets.getState().waiting).toEqual(waiting);
        expect(useAssets.getState().cancelled).toEqual([]);
      } else {
        expect(setupCancel.mock.calls).toEqual([[active.id]]);
        expect(trigger.isConnected).toBe(false);
        expect(useAssets.getState().waiting).toEqual([]);
        expect(useAssets.getState().cancelled.map((row) => row.ask)).toEqual([ask("b.safetensors")]);
        const stopped = outcome === "stopped";
        expect(useAssets.getState().job).toMatchObject({ id: active.id, status: stopped ? "paused" : "downloading" });
        expect(useAssets.getState().aside).toBe(stopped ? active.id : null);
        const alert = mount.querySelector('[role="alert"]');
        if (stopped) {
          expect(useAssets.getState().cancelProblem).toBeNull();
          expect(alert).toBeNull();
        } else {
          const problem = `setup/cancel: paused=false (${active.id})`;
          expect(useAssets.getState().cancelProblem).toBe(problem);
          expect(alert?.querySelector("b")?.textContent).toBe(en.models.alert.stopFailed);
          expect(alert?.textContent).toContain(en.models.alert.stopRetry);
          expect(alert?.querySelector("small")?.textContent).toBe(problem);
          expect(mount.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("20");
        }
      }
      expect(install).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      mount.remove();
      vi.unstubAllGlobals();
    }
  });

  it("does not replace the confirmed component with the job from an outstanding catalogue start", async () => {
    const state = useAssets.getState();
    let started: (result: { download: DownloadJob; file: string }) => void = () => undefined;
    install.mockReturnValue(new Promise((resolve) => { started = resolve; }));
    setupStatus.mockResolvedValue({ active: null });
    state.enqueue(ask("a.safetensors"), "A", 100, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(install).toHaveBeenCalledWith(ask("a.safetensors"));
    const active = { ...job("downloading"), id: "setup-before-start-response", ids: ["model-a-q8_0"] };
    state.seen(active);
    const cancelling = state.cancelDownloads(active, true, new Set(useAssets.getState().waiting));

    const replacement = fileJob("start-response", "a.safetensors", "downloading");
    setupStatus.mockResolvedValue({ active: replacement });
    setupCancel.mockResolvedValueOnce({ paused: false });
    started({ download: replacement, file: "models/a.safetensors" });
    await cancelling;

    expect(setupCancel.mock.calls).toEqual([[active.id]]);
    expect(useAssets.getState().job).toEqual(replacement);
    expect(useAssets.getState().flyingJob).toBe(replacement.id);
    expect(useAssets.getState().aside).toBeNull();
    expect(useAssets.getState().cancelProblem).toBe(`setup/cancel: paused=false (${active.id})`);
    expect(useAssets.getState().cancelled).toEqual([]);
  });

  it("retains terminal rows for the confirmed snapshot, preserving verified and later requests", async () => {
    const state = useAssets.getState();
    const completed = fileJob("cancel-c", "c.safetensors", "completed", { downloaded: 100, label: "C" });
    state.seen(completed);
    const verified = useAssets.getState().finished[0];
    const active = fileJob("cancel-a", "a.safetensors", "downloading", { downloaded: 20 });
    setupStatus.mockResolvedValue({ active: completed });
    install.mockResolvedValueOnce({ download: active, file: "models/a.safetensors" });
    state.enqueue(ask("a.safetensors"), "A", 100, null);
    state.enqueue(ask("b.safetensors"), "B", 100, null);
    await vi.advanceTimersByTimeAsync(0);
    let acknowledge: (result: { paused: boolean }) => void = () => undefined;
    setupCancel.mockReturnValue(new Promise<{ paused: boolean }>((resolve) => { acknowledge = resolve; }));
    const cancelling = state.cancelDownloads(null, true);
    expect(setupCancel.mock.calls).toEqual([["cancel-a"]]);
    expect(useAssets.getState().cancelled.map((row) => row.name)).toEqual(["B"]);
    state.enqueue(ask("d.safetensors"), "D", 100, null);
    expect(await state.pump(null)).toBe(false);
    expect(install.mock.calls).toEqual([[ask("a.safetensors")]]);

    const next = fileJob("cancel-d", "d.safetensors", "downloading");
    install.mockResolvedValue({ download: next, file: "models/d.safetensors" });
    setupStatus.mockResolvedValue({ active: { ...active, status: "paused" } });
    acknowledge({ paused: true });
    await cancelling;
    await vi.advanceTimersByTimeAsync(0);
    expect(setupCancel.mock.calls).toEqual([["cancel-a"]]);
    expect(install.mock.calls).toEqual([[ask("a.safetensors")], [ask("d.safetensors")]]);
    state.seen({ ...active, status: "completed" });
    expect(useAssets.getState().job?.id).toBe(next.id);
    expect(useAssets.getState().flying?.name).toBe("D");
    expect(useAssets.getState().finished).toEqual([verified]);
    expect(verified.name).toBe("C");
    expect(useAssets.getState().cancelled.map((row) => [row.name, row.part])).toEqual([["B", 0], ["A", 20]]);
  });

  it("keeps the active job when the stop fails and never sets a replacement job aside", async () => {
    const state = useAssets.getState();
    const active = fileJob("stop-a", "a.safetensors", "downloading");
    setupStatus.mockResolvedValue({ active });
    state.seen(active);
    state.enqueue(ask("b.safetensors"), "B", 100, null);
    setupCancel.mockRejectedValueOnce(new Error("stop refused"));
    await state.cancelDownloads(null, true);
    expect(useAssets.getState().waiting).toEqual([]);
    expect(useAssets.getState().cancelled.map((row) => row.name)).toEqual(["B"]);
    expect(useAssets.getState().job?.status).toBe("downloading");
    expect(useAssets.getState().aside).toBeNull();
    expect(useAssets.getState().cancelProblem).toBe("stop refused");

    const replacement = fileJob("stop-c", "c.safetensors", "downloading");
    setupStatus.mockResolvedValue({ active: replacement });
    setupCancel.mockResolvedValueOnce({ paused: false });
    await state.cancelDownloads(null, true);
    expect(setupCancel.mock.calls).toEqual([["stop-a"], ["stop-a"]]);
    expect(useAssets.getState().job?.id).toBe("stop-c");
    expect(useAssets.getState().aside).toBeNull();
    expect(useAssets.getState().cancelProblem).toContain("paused=false");
    expect(useAssets.getState().cancelled.map((row) => row.name)).toEqual(["B"]);
    expect(install).not.toHaveBeenCalled();
  });

  it("stops the file whose start response was outstanding at confirmation", async () => {
    const state = useAssets.getState();
    let started: (result: { download: DownloadJob; file: string }) => void = () => undefined;
    install.mockReturnValue(new Promise((resolve) => { started = resolve; }));
    setupStatus.mockResolvedValue({ active: null });
    state.enqueue(ask("a.safetensors"), "A", 100, null);
    await vi.advanceTimersByTimeAsync(0);
    state.enqueue(ask("b.safetensors"), "B", 100, null);
    const cancelling = state.cancelDownloads(null, true);
    expect(setupCancel).not.toHaveBeenCalled();

    const active = fileJob("starting-a", "a.safetensors", "downloading");
    setupCancel.mockResolvedValue({ paused: true });
    setupStatus.mockResolvedValue({ active: { ...active, status: "paused" } });
    started({ download: active, file: "models/a.safetensors" });
    await cancelling;
    await vi.advanceTimersByTimeAsync(0);
    expect(setupCancel).toHaveBeenCalledWith(active.id);
    expect(install.mock.calls).toEqual([[ask("a.safetensors")]]);
    expect(useAssets.getState().waiting).toEqual([]);
    expect(useAssets.getState().cancelled.map((row) => row.name)).toEqual(["B", "A"]);
    expect(useAssets.getState().flying).toBeNull();
    expect(useAssets.getState().aside).toBe(active.id);
  });

  it("keeps a paused file attached to its resumed job and rejects the old job's late result", async () => {
    const state = useAssets.getState();
    const first = fileJob("resume-a", "a.safetensors", "downloading");
    setupStatus.mockResolvedValue({ active: null });
    install.mockResolvedValue({ download: first, file: "models/a.safetensors" });
    state.enqueue(ask("a.safetensors"), "A", 100, null);
    await vi.advanceTimersByTimeAsync(0);
    state.seen({ ...first, status: "paused", downloaded: 25 });
    const resumed = { ...first, id: "resume-b", downloaded: 25 };
    state.seen(resumed);
    state.seen({ ...first, status: "failed", errorCode: "network" });
    expect(useAssets.getState().flyingJob).toBe(resumed.id);
    expect(useAssets.getState().waiting).toEqual([]);
    state.seen({ ...resumed, status: "completed" });
    expect(useAssets.getState().flying).toBeNull();
    expect(useAssets.getState().finished.map((row) => row.name)).toEqual(["A"]);
  });

  it("retries a metadata failure by file ID, leaving a healthy queued entry alone", async () => {
    const state = useAssets.getState();
    const metadata = fileJob("metadata-a", "a.safetensors", "downloading", { phase: "metadata", downloaded: 100 });
    state.seen(metadata);
    state.seen({ ...metadata, phase: undefined } as unknown as DownloadJob);
    expect(useAssets.getState().job?.phase).toBe("metadata");
    state.seen({ ...metadata, status: "failed", errorCode: "io", error: "metadata write failed" });
    const retry = fileJob("metadata-retry", "a.safetensors", "downloading", { phase: "metadata" });
    setupStatus.mockResolvedValue({ active: { ...metadata, status: "failed" } });
    setupDownload.mockResolvedValue({ download: retry });
    state.enqueue(ask("b.safetensors"), "B", 100, null);
    const queued = useAssets.getState().waiting.find((row) => row.name === "B");
    state.retryFailed();
    await vi.advanceTimersByTimeAsync(0);
    expect(setupDownload.mock.calls).toEqual([[[fileJobId(ask("a.safetensors"))]]]);
    expect(install).not.toHaveBeenCalled();
    expect(useAssets.getState().waiting).toEqual([queued]);
    expect(useAssets.getState().flyingJob).toBe(retry.id);
    setupCancel.mockResolvedValue({ paused: true });
    setupStatus.mockResolvedValue({ active: { ...retry, status: "paused" } });
    await state.cancelDownloads(null, true);
    expect(useAssets.getState().cancelled.map((row) => row.ask.file)).toEqual(["b.safetensors", "a.safetensors"]);

    const resumed = { ...retry, id: "metadata-resumed" };
    setupDownload.mockResolvedValue({ download: resumed });
    state.enqueue(ask("a.safetensors"), "A", 100, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(setupDownload.mock.calls).toEqual([[[fileJobId(ask("a.safetensors"))]], [[fileJobId(ask("a.safetensors"))]]]);
    expect(install).not.toHaveBeenCalled();
    expect(useAssets.getState().job).toMatchObject({ id: resumed.id, phase: "metadata" });
  });
});

describe("a deletion that can be taken back", () => {
  it("is sent when the window is being closed, whatever screen it shows", () => {
    deleteAsset.mockReturnValue(new Promise(() => undefined));
    useAssets.setState({ assets: [asset("a")] });
    useAssets.getState().stage([asset("a")]);
    window.dispatchEvent(new Event("pagehide"));
    expect(deleteAsset.mock.calls).toContainEqual(["a", true]);
  });

  it("hides the file at once and deletes it only after the time of Undo", async () => {
    deleteAsset.mockResolvedValue({ id: "a", name: "a", freed_bytes: 10, files: [] });
    useAssets.setState({ assets: [asset("a"), asset("b")], opened: "a" });
    useAssets.getState().stage([asset("a")]);
    expect(useAssets.getState().staged.map((one) => one.asset.id)).toEqual(["a"]);
    expect(useAssets.getState().opened).toBeNull();
    await vi.advanceTimersByTimeAsync(UNDO_MS - 100);
    expect(deleteAsset).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(deleteAsset).toHaveBeenCalledWith("a", false);
    expect(useAssets.getState().assets.map((one) => one.id)).toEqual(["b"]);
    expect(useAssets.getState().staged).toEqual([]);
  });

  it("deletes nothing after Undo", async () => {
    useAssets.setState({ assets: [asset("a")] });
    useAssets.getState().stage([asset("a")]);
    useAssets.getState().undo(["a"]);
    await vi.advanceTimersByTimeAsync(UNDO_MS + 1000);
    expect(deleteAsset).not.toHaveBeenCalled();
    expect(useAssets.getState().assets.map((one) => one.id)).toEqual(["a"]);
  });

  it("shows the file again with the reason when the service refused", async () => {
    deleteAsset.mockRejectedValue(new CatalogFailure("bin_failed", "The bin refused the file", {}));
    useAssets.setState({ assets: [asset("a")] });
    useAssets.getState().stage([asset("a")]);
    await useAssets.getState().flush(Infinity);
    expect(useAssets.getState().staged).toEqual([]);
    expect(useAssets.getState().assets.map((one) => one.id)).toEqual(["a"]);
    expect(useAssets.getState().deleteProblem?.text).toBe("The bin refused the file");
  });

  it("deletes several files at once, unticks them, and takes all of them back with one Undo", async () => {
    deleteAsset.mockResolvedValue({ id: "a", name: "a", freed_bytes: 10, files: [] });
    useAssets.setState({ assets: [asset("a"), asset("b"), asset("c")], chosen: ["a", "b", "c"] });
    useAssets.getState().stage([asset("a"), asset("b")]);
    expect(useAssets.getState().chosen).toEqual(["c"]);
    expect(useAssets.getState().staged.map((one) => one.asset.id)).toEqual(["a", "b"]);
    useAssets.getState().undo(null);
    await vi.advanceTimersByTimeAsync(UNDO_MS + 1000);
    expect(deleteAsset).not.toHaveBeenCalled();
    useAssets.getState().stage([asset("a"), asset("b")]);
    await vi.advanceTimersByTimeAsync(UNDO_MS + 1000);
    expect(deleteAsset.mock.calls.map((call) => call[0])).toEqual(["a", "b"]);
    expect(useAssets.getState().assets.map((one) => one.id)).toEqual(["c"]);
  });

  it("issues every deletion at once when the window is being closed, before any of them is answered", () => {
    deleteAsset.mockReturnValue(new Promise(() => undefined));
    useAssets.setState({ assets: [asset("a"), asset("b"), asset("c")] });
    useAssets.getState().stage([asset("a"), asset("b"), asset("c")]);
    void useAssets.getState().flush(Infinity, true);
    expect(deleteAsset.mock.calls).toEqual([["a", true], ["b", true], ["c", true]]);
    expect(useAssets.getState().staged).toEqual([]);
  });

  it("keeps the files whose deletion the service refused and removes the others", async () => {
    deleteAsset.mockImplementation((id: string) => (id === "b" ? Promise.reject(new CatalogFailure("bin_failed", "The bin refused the file", {})) : Promise.resolve({ id, name: id, freed_bytes: 10, files: [] })));
    useAssets.setState({ assets: [asset("a"), asset("b"), asset("c")] });
    useAssets.getState().stage([asset("a"), asset("b"), asset("c")]);
    await useAssets.getState().flush(Infinity);
    expect(useAssets.getState().assets.map((one) => one.id)).toEqual(["b"]);
    expect(useAssets.getState().deleteProblem?.text).toBe("The bin refused the file");
  });
});

describe("a download set aside", () => {
  it("stays aside while its pause lands and while it stands, and is forgotten once it runs again, is replaced or is gone", () => {
    const { seen, setAside } = useAssets.getState();
    setAside("j1");
    seen(job("downloading"));
    expect(useAssets.getState().aside).toBe("j1");
    seen(job("paused"));
    expect(useAssets.getState().aside).toBe("j1");
    seen(job("downloading"));
    expect(useAssets.getState().aside).toBeNull();
    setAside("j1");
    seen({ id: "j2", ids: ["x"], status: "paused" } as DownloadJob);
    expect(useAssets.getState().aside).toBeNull();
    setAside("j1");
    seen(null);
    expect(useAssets.getState().aside).toBeNull();
  });
});

describe("a rescan of the folders", () => {
  it("does not publish a malformed inventory to a download completion handler and recovers on retry", async () => {
    assets.mockResolvedValueOnce([asset("kept")]).mockResolvedValueOnce(undefined);
    await useAssets.getState().load();
    useAssets.getState().seen(fileJob("invalid-list", "a.safetensors", "completed", { label: "A" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(useAssets.getState()).toMatchObject({
      phase: "failed", problem: { code: "invalid_assets" }, assets: [asset("kept")],
      finished: [{ ask: { file: "a.safetensors" } }], staged: [],
    });
    assets.mockResolvedValueOnce([asset("new")]);
    await useAssets.getState().load();
    expect(useAssets.getState()).toMatchObject({ phase: "ready", problem: null, assets: [asset("new")] });
  });

  it("keeps the last valid inventory when a scan returns malformed rows or missing pending IDs", async () => {
    assets.mockResolvedValueOnce([asset("kept")]);
    await useAssets.getState().load();
    for (const result of [{ assets: [null], pending: [] }, { assets: [] }]) {
      scan.mockResolvedValueOnce(result);
      await useAssets.getState().rescan();
      expect(useAssets.getState()).toMatchObject({
        phase: "ready", problem: { code: "invalid_assets" }, assets: [asset("kept")], scanning: false,
      });
    }
  });

  it("shows why it failed even when the list was asked for meanwhile", async () => {
    let fail: (problem: unknown) => void = () => undefined;
    scan.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    assets.mockResolvedValue([asset("a")]);
    const scanning = useAssets.getState().rescan();
    await useAssets.getState().load();
    fail(new CatalogFailure("io", "The folder cannot be read", {}));
    await scanning;
    expect(useAssets.getState().problem?.text).toBe("The folder cannot be read");
    expect(useAssets.getState().phase).toBe("ready");
    expect(useAssets.getState().assets.map((one) => one.id)).toEqual(["a"]);
    expect(useAssets.getState().scanning).toBe(false);
  });
});
