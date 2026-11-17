import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadJob } from "../src/lib/api";
import { CatalogFailure, type Asset, type FileAsk } from "../src/lib/catalog";
import { UNDO_MS } from "../src/components/models/modelsLogic";

const install = vi.fn();
const deleteAsset = vi.fn();
const assets = vi.fn();
const scan = vi.fn();
vi.mock("../src/lib/catalogClient", () => ({ catalog: { install: (ask: FileAsk) => install(ask), deleteAsset: (id: string, keepalive: boolean) => deleteAsset(id, keepalive), assets: () => assets(), scan: () => scan() } }));
const setupStatus = vi.fn();
vi.mock("../src/lib/api", () => ({ api: { setupStatus: () => setupStatus() } }));

const { useAssets } = await import("../src/components/models/assetsStore");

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
  setupStatus.mockReset();
  setupStatus.mockResolvedValue({ active: job("downloading") });
  scan.mockReset();
  localStorage.clear();
  useAssets.setState({ assets: [], waiting: [], movedJob: null, staged: [], placed: {}, aside: null, deleteProblem: null, asking: null, opened: null, starts: 0, chosen: [], anchor: null, several: false, driveProblem: null, phase: "idle", problem: null, scanning: false });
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
    expect(useAssets.getState().waiting).toEqual([{ ask: ask("a.safetensors"), name: "A", bytes: 100, url: "https://site/5", ran: true, part: 40, problem: { ...refusal, url: "https://site/5" } }]);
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
    expect(useAssets.getState().waiting).toEqual([{ ask: ask("d.safetensors"), name: "D", bytes: 100, url: null, ran: false, part: 0, problem: null }]);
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
    useAssets.setState({ waiting: [{ ask: ask("a.safetensors"), name: "A", bytes: 100, url: null, problem: null, ran: false, part: 0 }] });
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
    const row = { ask: ask("a.safetensors"), name: "A", bytes: 100, url: null, problem: null, ran: false, part: 0 };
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

describe("a deletion that can be taken back", () => {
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
