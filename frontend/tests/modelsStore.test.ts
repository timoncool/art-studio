import { beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogFailure, type Entry, type FileAsk, type SourceInfo } from "../src/lib/catalog";

const entryOf = vi.fn();
const search = vi.fn();
vi.mock("../src/lib/catalogClient", () => ({
  catalog: { entry: (source: string, id: string, adult: boolean) => entryOf(source, id, adult), search: (query: string) => search(query) },
}));
vi.mock("../src/components/create/createStore", () => ({ useCreate: { getState: () => ({ models: [{ family: "krea2-turbo", name: "Krea", engine: "sd", place: "local" }, { family: "flux", name: "Flux", engine: "sd", place: "local" }], loaded: true }) } }));
const enqueue = vi.fn();
vi.mock("../src/components/models/assetsStore", () => ({ useAssets: { getState: () => ({ enqueue: (ask: FileAsk, name: string, bytes: number, url: string | null) => enqueue(ask, name, bytes, url) }) } }));

const { useModels } = await import("../src/components/models/modelsStore");
const { usePicks } = await import("../src/components/models/picksStore");

const civitai = { id: "civitai", name: "Civitai", many_families: true, sorts: ["downloads", "newest"], periods: true, adult_toggle: true, key_set: false, needs_key_for: [] } as unknown as SourceInfo;
const file = (name: string, patch: object = {}) => ({ name, bytes: 100, sha256: "aa", needs_key: false, installed: null, primary: true, format: "safetensors", quant: null, url: name, ...patch });
const picture = (url: string) => ({ media: { url, width: 1, height: 1, kind: "image", preview_url: null, adult_level: 0 }, prompt: null, negative: null, params: {} });
const entry = (id: string, versions: string[] = ["9", "8"], patch: object = {}) => ({
  source: "civitai", id, name: `Model ${id}`, installed: null, url: `https://site/${id}`,
  versions: versions.map((version) => ({ id: version, name: version, installed: null, files: [file(`${id}-${version}.safetensors`, patch)], examples: [picture(`${id}-${version}-a`), picture(`${id}-${version}-b`)] })),
}) as unknown as Entry;
const later = <T,>() => {
  let done: (value: T) => void = () => undefined;
  let fail: (problem: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => { done = resolve; fail = reject; });
  return { promise, done, fail };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  entryOf.mockReset();
  search.mockReset();
  enqueue.mockReset();
  search.mockResolvedValue({ items: [], next: null });
  useModels.setState({
    sources: [civitai], tab: "mine", filters: {}, adult: false, opened: null, entry: null, entryPhase: "idle", version: null,
    lineages: {}, pictures: {}, pictureProblems: {}, presets: {}, presetProblem: null, hiddenBases: [], hide: { installed: false, early: false, paid: false },
  });
  usePicks.setState({ picks: [] });
});

describe("reading an open page again", () => {
  it("keeps the version a person chose while the page was being read again", async () => {
    entryOf.mockResolvedValueOnce(entry("5"));
    await useModels.getState().open({ source: "civitai", id: "5" });
    expect(useModels.getState().version).toBe("9");
    const again = later<Entry>();
    entryOf.mockReturnValueOnce(again.promise);
    const reading = useModels.getState().reread();
    useModels.getState().setVersion("8");
    again.done(entry("5"));
    await reading;
    expect(useModels.getState().version).toBe("8");
  });

  it("asks for the page with the new 18+ setting and keeps the chosen version", async () => {
    entryOf.mockResolvedValue(entry("5"));
    await useModels.getState().open({ source: "civitai", id: "5" });
    useModels.getState().setVersion("8");
    useModels.getState().setAdult(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(entryOf).toHaveBeenLastCalledWith("civitai", "5", true);
    expect(useModels.getState().version).toBe("8");
    expect(useModels.getState().entryPhase).toBe("ready");
  });

  it("asks again for a page that was still being read when 18+ was switched", async () => {
    const first = later<Entry>();
    entryOf.mockReturnValueOnce(first.promise);
    const opening = useModels.getState().open({ source: "civitai", id: "5" });
    entryOf.mockResolvedValueOnce(entry("5", ["9"]));
    useModels.getState().setAdult(true);
    first.done(entry("5", ["stale"]));
    await opening;
    await vi.advanceTimersByTimeAsync(0);
    expect(entryOf.mock.calls.map((call) => call[2])).toEqual([false, true]);
    expect(useModels.getState().entry?.versions[0].id).toBe("9");
  });

  it("tells the tiles the newest version and the pictures of a page it read", async () => {
    entryOf.mockResolvedValue(entry("5"));
    await useModels.getState().open({ source: "civitai", id: "5" });
    expect(useModels.getState().lineages["civitai:5"].map((one) => [one.version, one.hashes])).toEqual([["9", ["aa"]], ["8", ["aa"]]]);
    expect(useModels.getState().pictures["civitai:5"].map((one) => one.url)).toEqual(["5-9-a", "5-9-b"]);
  });
});

describe("the pictures of a tile under the pointer", () => {
  it("are read once for a model", async () => {
    entryOf.mockResolvedValue(entry("5"));
    await useModels.getState().hover({ source: "civitai", id: "5" });
    await useModels.getState().hover({ source: "civitai", id: "5" });
    expect(entryOf).toHaveBeenCalledTimes(1);
    expect(useModels.getState().pictures["civitai:5"]).toHaveLength(2);
  });

  it("are read for one model at a time", async () => {
    const first = later<Entry>();
    entryOf.mockReturnValueOnce(first.promise);
    const reading = useModels.getState().hover({ source: "civitai", id: "5" });
    await useModels.getState().hover({ source: "civitai", id: "6" });
    expect(entryOf).toHaveBeenCalledTimes(1);
    first.done(entry("5"));
    await reading;
    entryOf.mockResolvedValueOnce(entry("6"));
    await useModels.getState().hover({ source: "civitai", id: "6" });
    expect(useModels.getState().pictures["civitai:6"]).toHaveLength(2);
  });

  it("keep the reason of a failed read and do not ask for that model again", async () => {
    entryOf.mockRejectedValue(new CatalogFailure("not_found", "The site has no such model", {}));
    await useModels.getState().hover({ source: "civitai", id: "5" });
    await useModels.getState().hover({ source: "civitai", id: "5" });
    expect(entryOf).toHaveBeenCalledTimes(1);
    expect(useModels.getState().pictureProblems["civitai:5"].text).toBe("The site has no such model");
  });

  it("are not asked for while the site asks to wait, and are asked for again after", async () => {
    vi.setSystemTime(1_000_000);
    entryOf.mockRejectedValueOnce(new CatalogFailure("rate_limited", "The site asks to wait", { retry_after_seconds: 40 }));
    await useModels.getState().hover({ source: "civitai", id: "5" });
    expect(useModels.getState().pictureProblems["civitai:5"].seconds).toBe(40);
    await useModels.getState().hover({ source: "civitai", id: "6" });
    await useModels.getState().hover({ source: "civitai", id: "5" });
    expect(entryOf).toHaveBeenCalledTimes(1);
    vi.setSystemTime(1_000_000 + 41_000);
    entryOf.mockResolvedValue(entry("5"));
    await useModels.getState().hover({ source: "civitai", id: "5" });
    expect(useModels.getState().pictures["civitai:5"]).toHaveLength(2);
    expect(useModels.getState().pictureProblems["civitai:5"]).toBeUndefined();
  });
});

describe("presets and hidden bases of a site's tab", () => {
  it("bring a set of filters back by its name", async () => {
    useModels.getState().setTab("civitai");
    useModels.getState().setFilters({ kind: "lora", sort: "newest" });
    useModels.getState().setHide({ paid: true });
    useModels.getState().savePreset("Fresh LoRAs");
    useModels.getState().setFilters({ kind: null, sort: "downloads" });
    useModels.getState().setHide({ paid: false });
    useModels.getState().setText("cat");
    useModels.getState().applyPreset("Fresh LoRAs");
    expect(useModels.getState().filters.civitai).toMatchObject({ kind: "lora", sort: "newest", text: "cat" });
    expect(useModels.getState().hide.paid).toBe(true);
    useModels.getState().dropPreset("Fresh LoRAs");
    expect(useModels.getState().presets.civitai).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
  });

  it("say that a preset no longer fits a site that lost its order", () => {
    useModels.getState().setTab("civitai");
    useModels.setState({ presets: { civitai: [{ name: "Old", kind: null, families: [], sort: "relevance", period: "all_time", hide: { installed: false, early: false, paid: false } }] } });
    const before = useModels.getState().filters.civitai;
    useModels.getState().applyPreset("Old");
    expect(useModels.getState().presetProblem).toBe("Old");
    expect(useModels.getState().filters.civitai).toBe(before);
  });

  it("offer a new tab only the bases that are not hidden, and drop a hidden base from the chosen ones", () => {
    useModels.getState().setBaseHidden("flux", true);
    useModels.getState().setTab("civitai");
    expect(useModels.getState().filters.civitai.families).toEqual(["krea2-turbo"]);
    useModels.getState().setBaseHidden("krea2-turbo", true);
    expect(useModels.getState().filters.civitai.families).toEqual([]);
    expect(useModels.getState().hiddenBases).toEqual(["flux", "krea2-turbo"]);
    useModels.getState().setBaseHidden("flux", false);
    expect(useModels.getState().hiddenBases).toEqual(["krea2-turbo"]);
  });
});

describe("models and files chosen for a batch", () => {
  it("read a chosen model's page for its main file and its size", async () => {
    entryOf.mockResolvedValue(entry("5"));
    usePicks.getState().toggle({ source: "civitai", id: "5", name: "Five" });
    expect(usePicks.getState().picks[0].picked).toEqual({ state: "reading" });
    await vi.advanceTimersByTimeAsync(0);
    expect(usePicks.getState().picks[0]).toMatchObject({ name: "Model 5", picked: { state: "ready", version: "9", file: "5-9.safetensors", bytes: 100 } });
    usePicks.getState().toggle({ source: "civitai", id: "5", name: "Five" });
    expect(usePicks.getState().picks).toEqual([]);
  });

  it("add models by links once each and read them one after another", async () => {
    const first = later<Entry>();
    entryOf.mockReturnValueOnce(first.promise);
    entryOf.mockResolvedValueOnce(entry("6"));
    usePicks.getState().add([{ source: "civitai", id: "5" }, { source: "civitai", id: "6" }]);
    usePicks.getState().add([{ source: "civitai", id: "5" }]);
    expect(usePicks.getState().picks).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(entryOf).toHaveBeenCalledTimes(1);
    first.done(entry("5"));
    await vi.advanceTimersByTimeAsync(0);
    expect(usePicks.getState().picks.map((one) => one.picked.state)).toEqual(["ready", "ready"]);
  });

  it("keep the reason of a page that was not read and read it again on request", async () => {
    entryOf.mockRejectedValueOnce(new CatalogFailure("not_found", "The site has no such model", {}));
    usePicks.getState().add([{ source: "civitai", id: "5" }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(usePicks.getState().picks[0].picked).toMatchObject({ state: "failed", problem: { text: "The site has no such model" } });
    entryOf.mockResolvedValueOnce(entry("5"));
    usePicks.getState().retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(usePicks.getState().picks[0].picked.state).toBe("ready");
  });

  it("send to the queue only what needs no question, never without the check, and leave the rest for a person", async () => {
    entryOf.mockResolvedValueOnce(entry("5"));
    entryOf.mockResolvedValueOnce(entry("6", ["9"], { sha256: null }));
    entryOf.mockResolvedValueOnce(entry("7", ["9"], { needs_key: true }));
    usePicks.getState().add([{ source: "civitai", id: "5" }, { source: "civitai", id: "6" }, { source: "civitai", id: "7" }]);
    await vi.advanceTimersByTimeAsync(0);
    usePicks.getState().download();
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith({ source: "civitai", entry: "5", version: "9", file: "5-9.safetensors", adult: false, accept_unverified: false }, "Model 5 · 5-9.safetensors", 100, "https://site/5");
    expect(usePicks.getState().picks.map((one) => one.picked)).toEqual([{ state: "look", why: "unverified" }, { state: "look", why: "key" }]);
  });

  it("tick several files of an open version, each with its own verdict", () => {
    const model = { source: "civitai", id: "5", name: "Five" };
    usePicks.getState().toggleFile(model, "9", file("a.safetensors") as never);
    usePicks.getState().toggleFile(model, "9", file("b.gguf", { bytes: 300 }) as never);
    usePicks.getState().toggleFile(model, "9", file("c.bin", { sha256: null }) as never);
    expect(usePicks.getState().picks.map((one) => one.picked.state)).toEqual(["ready", "ready", "look"]);
    usePicks.getState().toggleFile(model, "9", file("c.bin", { sha256: null }) as never);
    usePicks.getState().download();
    expect(enqueue.mock.calls.map((call) => [(call[0] as FileAsk).file, call[1], call[2]])).toEqual([["a.safetensors", "Five · a.safetensors", 100], ["b.gguf", "Five · b.gguf", 300]]);
    expect(usePicks.getState().picks).toEqual([]);
  });

  it("send from a model's page only the files ticked on that page, and leave the rest of the selection as it is", async () => {
    entryOf.mockResolvedValueOnce(entry("6"));
    usePicks.getState().add([{ source: "civitai", id: "6" }]);
    await vi.advanceTimersByTimeAsync(0);
    const model = { source: "civitai", id: "5", name: "Five", url: "https://site/5" };
    usePicks.getState().toggleFile(model, "9", file("a.safetensors") as never);
    usePicks.getState().toggleFile({ source: "civitai", id: "7", name: "Seven" }, "9", file("z.safetensors") as never);
    usePicks.getState().download(model);
    expect(enqueue.mock.calls.map((call) => [(call[0] as FileAsk).file, call[3]])).toEqual([["a.safetensors", "https://site/5"]]);
    expect(usePicks.getState().picks.map((one) => one.key)).toEqual(["civitai:6", "civitai:7:9:z.safetensors"]);
  });
});
