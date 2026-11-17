import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadJob } from "../src/lib/api";
import { CatalogFailure, type Asset, type FileAsk } from "../src/lib/catalog";
import { UNDO_MS } from "../src/components/models/modelsLogic";

const install = vi.fn();
const deleteAsset = vi.fn();
const assets = vi.fn();
vi.mock("../src/lib/catalogClient", () => ({ catalog: { install: (ask: FileAsk) => install(ask), deleteAsset: (id: string) => deleteAsset(id), assets: () => assets() } }));
const setupStatus = vi.fn();
vi.mock("../src/lib/api", () => ({ api: { setupStatus: () => setupStatus() } }));

const { useAssets } = await import("../src/components/models/assetsStore");

const ask = (file: string): FileAsk => ({ source: "civitai", entry: "5", version: "9", file, adult: false, accept_unverified: false });
const job = (status: DownloadJob["status"]) => ({ id: "j1", ids: ["x"], status }) as DownloadJob;
const asset = (id: string) => ({ id, name: id, bytes: 10 }) as Asset;

beforeEach(() => {
  vi.useFakeTimers();
  install.mockReset();
  deleteAsset.mockReset();
  assets.mockReset();
  setupStatus.mockReset();
  setupStatus.mockResolvedValue({ active: job("downloading") });
  useAssets.setState({ assets: [], waiting: [], staged: [], placed: {}, aside: null, deleteProblem: null, asking: null, opened: null, starts: 0 });
});

describe("the queue runs by itself, whatever screen is shown", () => {
  it("asks the downloader's state while a file waits and starts the file when the downloader is free", async () => {
    install.mockResolvedValue({ download: job("downloading"), file: "f" });
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100);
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
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100);
    await vi.advanceTimersByTimeAsync(0);
    expect(install).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(useAssets.getState().waiting[0].problem).toMatchObject({ code: "gated", url: "https://huggingface.co/x/y" });
    const asked = setupStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(setupStatus).toHaveBeenCalledTimes(asked);
    warn.mockRestore();
  });
});

describe("the queue of installs", () => {
  it("keeps the files waiting while a download runs or is stopped", async () => {
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100);
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100);
    expect(useAssets.getState().waiting).toHaveLength(1);
    for (const status of ["downloading", "paused", "interrupted", "failed"] as const) expect(await useAssets.getState().pump(job(status))).toBe(false);
    expect(install).not.toHaveBeenCalled();
  });

  it("hands the first waiting file to a free downloader and remembers where the file goes", async () => {
    install.mockResolvedValue({ download: job("downloading"), file: "models/lora/krea2-raw/a.safetensors" });
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100);
    useAssets.getState().enqueue(ask("b.safetensors"), "B", 50);
    expect(await useAssets.getState().pump(job("completed"))).toBe(true);
    expect(install).toHaveBeenCalledWith(ask("a.safetensors"));
    expect(useAssets.getState().waiting.map((one) => one.name)).toEqual(["B"]);
    expect(useAssets.getState().placed["catalog:civitai:5:9:a.safetensors"]).toBe("models/lora/krea2-raw/a.safetensors");
  });

  it("starts the next file once a stopped download was set aside", async () => {
    install.mockResolvedValue({ download: job("downloading"), file: "f" });
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100);
    useAssets.getState().setAside("j1");
    expect(await useAssets.getState().pump(job("failed"))).toBe(true);
  });

  it("reads the library again when the file was there already", async () => {
    install.mockResolvedValue({ installed: "asset-1" });
    assets.mockResolvedValue([asset("asset-1")]);
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100);
    expect(await useAssets.getState().pump(null)).toBe(false);
    expect(useAssets.getState().waiting).toEqual([]);
    expect(useAssets.getState().assets.map((one) => one.id)).toEqual(["asset-1"]);
  });

  it("keeps a refused file in the queue with the refusal, and does not start it again by itself", async () => {
    install.mockRejectedValue(new CatalogFailure("key_required", "The site wants a key", { source: "civitai" }));
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100);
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
    useAssets.getState().enqueue(ask("a.safetensors"), "A", 100);
    await useAssets.getState().pump(null);
    expect(useAssets.getState().waiting[0].problem).toBeNull();
  });
});

describe("a deletion that can be taken back", () => {
  it("hides the file at once and deletes it only after the time of Undo", async () => {
    deleteAsset.mockResolvedValue({ id: "a", name: "a", freed_bytes: 10, files: [] });
    useAssets.setState({ assets: [asset("a"), asset("b")], opened: "a" });
    useAssets.getState().stage(asset("a"));
    expect(useAssets.getState().staged.map((one) => one.asset.id)).toEqual(["a"]);
    expect(useAssets.getState().opened).toBeNull();
    await vi.advanceTimersByTimeAsync(UNDO_MS - 100);
    expect(deleteAsset).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(deleteAsset).toHaveBeenCalledWith("a");
    expect(useAssets.getState().assets.map((one) => one.id)).toEqual(["b"]);
    expect(useAssets.getState().staged).toEqual([]);
  });

  it("deletes nothing after Undo", async () => {
    useAssets.setState({ assets: [asset("a")] });
    useAssets.getState().stage(asset("a"));
    useAssets.getState().undo("a");
    await vi.advanceTimersByTimeAsync(UNDO_MS + 1000);
    expect(deleteAsset).not.toHaveBeenCalled();
    expect(useAssets.getState().assets.map((one) => one.id)).toEqual(["a"]);
  });

  it("shows the file again with the reason when the service refused", async () => {
    deleteAsset.mockRejectedValue(new CatalogFailure("bin_failed", "The bin refused the file", {}));
    useAssets.setState({ assets: [asset("a")] });
    useAssets.getState().stage(asset("a"));
    await useAssets.getState().flush(Infinity);
    expect(useAssets.getState().staged).toEqual([]);
    expect(useAssets.getState().assets.map((one) => one.id)).toEqual(["a"]);
    expect(useAssets.getState().deleteProblem?.text).toBe("The bin refused the file");
  });
});
