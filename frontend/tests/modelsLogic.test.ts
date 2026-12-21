import { familyCoverUrl } from "../src/lib/familyCovers";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Asset as CreateAsset, ModelCard } from "../src/lib/art";
import { api, type DownloadJob } from "../src/lib/api";
import { CatalogFailure, type Asset, type Card, type Entry, type Example, type FileRef, type Kind, type SourceInfo, type Version } from "../src/lib/catalog";
import { catalog } from "../src/lib/catalogClient";
import { useStore } from "../src/store";
import { formRecipe, useCreate } from "../src/components/create/createStore";
import type { ModelInstall } from "../src/components/create/useModelInstall";
import { useLora } from "../src/components/create/sections/lora/store";
import { useAssets } from "../src/components/models/assetsStore";
import ModelPage from "../src/components/models/ModelPage";
import { useModels } from "../src/components/models/modelsStore";
import { cancelExampleDownload } from "../src/components/models/toCreate";
import en from "../src/locales/en.json";
import "../src/lib/i18n";
import {
  baseWord, civitaiLinkOptions, blurRadius, clampTile, columnsFor, dateWord, DELETE_ARM_MS, deleteArmsIn, downloaderFree, downloadsSum, dueDeletes, exampleLoras, exampleRecipe, failureView,
  familiesFor, fileJobId, filtersFor, gridTakes, installCheck, isLink, keptFilters, linkArrived, loraCard, shownCards, matchesWord, PAGE_SIZE, plainText, primaryFile, programFamilies, recognise, rowsShown, searchQuery, setFor,
  duplicateCopyCounts, shownAssets, siteFamilies, sizeAccepted, stepIndex, TILE_DEFAULT, TILE_MAX, TILE_MIN, tileMark, toggleFamily, UNDO_MS, versionMarks, wantsKey, withTriggers,
  assetOf, authorKey, downloadsMark, earlierKey, failedDownloads, earlierOf, favouriteCards, favouriteOf, finishedRow, ignoredModel, ignoredOf, ignoredVersion, keptFavourites, keptFinished, keptHide, keptWords, NOT_IGNORED, oldFiles, replacedBy, withFinished,
  cardAsset, fileVerdict, hoverPictures, HOVER_PICTURES, keptPresets, loraSyntax, lineageOf, tileQuants, askOfJob, failedRow, keptQueue, withRow, failedFile, offeredFamilies, pickOf, picksSum, presetOf, readLinks, shownJob, tilesInFrame, toggled, withPreset,
  type Owned, type Picked,
} from "../src/components/models/modelsLogic";

const civitai = { id: "civitai", many_families: true, sorts: ["downloads", "newest", "rating"], periods: true, adult_toggle: true } as SourceInfo;
const hf = { id: "hf", many_families: false, sorts: ["downloads", "newest"], periods: false, adult_toggle: false } as SourceInfo;
const rule = { min_side: 512, max_side: 2048, multiple: 16, max_pixels: 2048 * 1024 };
const model = (patch: Partial<ModelCard> = {}) => ({ id: "krea", family: "krea2-turbo", unavailable: null, size: rule, caps: { negative_prompt: true }, ...patch }) as ModelCard;
const example = (patch: Partial<Example>): Example => ({ media: { url: "u", width: 1, height: 1, kind: "image", preview_url: null, adult_level: 0 }, prompt: "a cat", negative: null, params: {}, ...patch });

vi.mock("../src/components/create/sections/lora/watch", () => ({ start: vi.fn() }));
// assetsStore starts its first drive on import. Intercept that read too, so
// a live localhost request can't hold the queue past the first test's click.
vi.mock("../src/lib/api", async (original) => {
  const actual = await original<typeof import("../src/lib/api")>();
  return { ...actual, api: { ...actual.api, setupStatus: vi.fn(async () => ({ active: null })) } };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("sending a catalogue example to Create", () => {
  const profile = model({ name: "Krea", params: [], caps: { lora: true, negative_prompt: true } as ModelCard["caps"], defaults: { width: 1024, height: 1024, steps: 20, guidance: 1, sampler: "euler", scheduler: null } });
  const other = { ...profile, id: "other", family: "other" };
  const family = profile.family;
  const source = "civitai";
  const style: Asset = {
    id: "style", name: "Style", kind: "lora", sub_kind: null, family, base: null, file: "models/lora/style.safetensors",
    bytes: 50, sha256: "11", verified: true, origin: null, triggers: [], licence: null, description: null,
    installed_at: null, cover: false, examples: [], copies: [], problems: [],
  };
  const file = {
    name: "detail.safetensors", sha256: "22", bytes: 50, primary: true, installed: null,
    format: "safetensors", quant: null, url: "https://example.test/download", needs_key: false,
  } satisfies FileRef;
  const detail: Asset = {
    ...style, id: "detail", name: "Detail", file: "models/lora/detail.safetensors", sha256: file.sha256,
    origin: { source, entry: "detail", version: "detail-v1", file: file.name, url: "https://civitai.com/models/2" },
  };
  const version: Version = { id: "v1", name: "V1", family, base: null, published: null, installed: null, access: { kind: "open" }, triggers: [], files: [], examples: [
    example({ negative: "blurry", params: { size: "1024x1024", steps: 24, cfg: 3.25, sampler: "DPM++ 2M", seed: 31, loras: [{ name: "Style", weight: 0 }, { name: "Detail", weight: -0.375 }] } }),
    example({ media: { ...example({}).media, url: "v" }, prompt: "Another example", params: { loras: [{ name: "Style", weight: 0.4 }] } }),
  ] };
  const card: Entry = {
    source, id: "base", name: "Base", kind: "checkpoint", family, url: "https://civitai.com/models/1", versions: [version],
    author: null, sub_kind: null, base: null, adult_level: 0, cover: null, downloads: null, likes: null, updated: null, access: null,
    installed: null, description: null, licence: { name: null, url: null, commercial: null, derivatives: null, credit_required: null },
  };
  const detailPage: Entry = {
    ...card, id: detail.id, kind: "lora", name: detail.name, url: detail.origin!.url,
    versions: [{ ...version, id: detail.origin!.version, files: [file], examples: [] }],
  };
  const installAsk = { source, entry: detail.id, version: detail.origin!.version, file: file.name, adult: false, accept_unverified: false };
  const install = { status: null, error: null } as ModelInstall;
  let host: HTMLDivElement;
  let root: Root;
  let finishInstall: (() => void) | undefined;
  function waitForInstall() {
    let resolve!: (value: { installed: string }) => void;
    let reject!: (problem: Error) => void;
    const response = new Promise<{ installed: string }>((done, fail) => { resolve = done; reject = fail; });
    const installMock = vi.spyOn(catalog, "install").mockReturnValue(response);
    finishInstall = () => {
      if (installMock.mock.calls.length) reject(new CatalogFailure("cancelled", "Test ended before download completed.", { source }));
    };
    return { resolve, reject };
  }

  const click = async (selector: string, label: string) => {
    const button = [...host.querySelectorAll<HTMLButtonElement>(selector)].find((one) => one.textContent?.includes(label));
    expect(button?.disabled).toBe(false);
    await act(async () => button!.click());
  };

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    useStore.setState({ section: "models" });
    useCreate.setState({ models: [profile, other], modelId: profile.id, prompt: "My draft", guidance: "5", sampler: "heun" });
    useLora.setState({ entries: [], modelKey: null });
    useAssets.setState({ assets: [style], phase: "ready", waiting: [], finished: [], flying: null, flyingJob: null, job: null, aside: null });
    useModels.setState({ sources: [civitai], opened: { source, id: card.id }, entry: card, entryPhase: "ready", version: version.id });
    vi.mocked(api.setupStatus).mockResolvedValue({ active: null } as Awaited<ReturnType<typeof api.setupStatus>>);
    vi.spyOn(catalog, "search").mockResolvedValue({ items: [detailPage], next: null });
    vi.spyOn(catalog, "entry").mockResolvedValue(detailPage);
  });

  afterEach(async () => {
    cancelExampleDownload();
    await act(async () => {
      root.unmount();
      finishInstall?.();
      finishInstall = undefined;
    });
    host.remove();
    vi.restoreAllMocks();
  });

  const request = async (downloadOnly = false) => {
    await act(async () => root.render(createElement(ModelPage, { families: [], install })));
    await click(".md-example:first-child button", en.models.toCreate);
    const expectedSend = downloadOnly ? en.models.loras.without : en.models.loras.withInstalled;
    expect([...host.querySelectorAll(".md-dialog button")].some((button) => button.textContent?.trim() === expectedSend)).toBe(true);
    const downloadLabel = downloadOnly ? en.models.loras.downloadOnly : en.models.loras.install;
    await click(".md-dialog button", downloadLabel.split("{{")[0].trim());
    expect(catalog.install).toHaveBeenCalledWith(installAsk);
    expect(useCreate.getState().prompt).toBe("My draft");
  };

  it.each(["unchanged", "changed profile", "changed example", "changed catalogue page", "edited draft", "edited stack"] as const)("applies a completed install only for the unchanged selection (%s)", async (selection) => {
    const result = waitForInstall();
    vi.spyOn(catalog, "assets").mockResolvedValue([style, detail]);
    await request();
    if (selection === "changed profile") {
      useCreate.getState().set({ modelId: other.id });
      useCreate.getState().set({ modelId: profile.id });
    }
    if (selection === "changed example") {
      await act(async () => useModels.setState({ opened: { source, id: card.id }, entry: card, entryPhase: "ready", version: version.id }));
      await click(".md-example:nth-child(2) button", en.models.toCreate);
    }
    if (selection === "changed catalogue page") {
      await act(async () => useModels.setState({ opened: { source, id: detail.id }, entry: detailPage, entryPhase: "ready", version: detail.origin!.version }));
    }
    if (selection === "edited draft") useCreate.getState().set({ prompt: "My updated draft" });
    if (selection === "edited stack") {
      const installed: CreateAsset = { ...style, examples: [] };
      useLora.getState().add(installed);
    }
    await act(async () => result.resolve({ installed: detail.id }));
    expect(useAssets.getState().finished).toHaveLength(1);
    if (selection !== "unchanged") {
      expect(useCreate.getState().prompt).toBe(selection === "edited draft" ? "My updated draft" : "My draft");
      expect(useLora.getState().entries.map((one) => one.asset)).toEqual(selection === "edited stack" ? [style.id] : []);
      return;
    }
    expect(formRecipe(useCreate.getState(), profile)).toMatchObject({
      model: profile.id, prompt: "a cat", negative: "blurry", width: 1024, height: 1024, steps: 24, guidance: 3.25, sampler: "dpm++2m", seed: 31,
      loras: [{ asset: style.id, weight: 0 }, { asset: detail.id, weight: -0.375 }],
    });
    expect(useStore.getState().section).toBe("create");
    useCreate.getState().set({ prompt: "My next draft" });
    await act(async () => useAssets.getState().load());
    expect(useCreate.getState().prompt).toBe("My next draft");
    expect(useLora.getState().entries).toHaveLength(2);
  });

  it("offers download only when there is no usable model in the example's family", async () => {
    const result = waitForInstall();
    vi.spyOn(catalog, "assets").mockResolvedValue([style, detail]);
    useCreate.setState({ models: [other], modelId: other.id });
    await request(true);
    await act(async () => result.resolve({ installed: detail.id }));
    expect(useCreate.getState().prompt).toBe("My draft");
    expect(useCreate.getState().modelId).toBe(other.id);
    expect(useModels.getState().opened?.id).toBe(card.id);
  });

  it("waits for completion of the selected file even if it is listed early", async () => {
    const result = waitForInstall();
    vi.spyOn(catalog, "assets").mockResolvedValue([style, detail]);
    await request();

    await act(async () => useAssets.getState().load());
    expect(useCreate.getState().prompt).toBe("My draft");
    await act(async () => result.resolve({ installed: detail.id }));
    expect(useCreate.getState().prompt).toBe("a cat");
  });

  it("leaves the draft alone when catalogue identity matches but the installed checksum differs", async () => {
    const result = waitForInstall();
    vi.spyOn(catalog, "assets").mockResolvedValue([style, { ...detail, sha256: "different" }]);
    await request();
    await act(async () => result.resolve({ installed: detail.id }));
    expect(useCreate.getState().prompt).toBe("My draft");
    expect(useLora.getState().entries).toEqual([]);
  });

  it("does not apply the example after a queued file was cancelled, even when its earlier response finishes", async () => {
    const result = waitForInstall();
    vi.spyOn(catalog, "assets").mockResolvedValue([style, detail]);
    await request();
    const queued = useAssets.getState().waiting[0];
    expect(queued).toBeTruthy();
    await act(async () => useAssets.getState().drop(queued.ask));
    await act(async () => result.resolve({ installed: detail.id }));
    expect(useCreate.getState().prompt).toBe("My draft");
    expect(useLora.getState().entries).toEqual([]);
  });

  it("keeps the draft when a running download is cancelled and a later job installs the same file", async () => {
    const job: DownloadJob = {
      id: "example-download", ids: [fileJobId(installAsk)], status: "downloading", phase: "download",
      downloaded: 1, total: 50, speedBps: 20, waitingS: 0, parts: [], startedAt: 1, updatedAt: 1,
    };
    let active: DownloadJob | null = null;
    vi.mocked(api.setupStatus).mockImplementation(async () => ({ active }) as Awaited<ReturnType<typeof api.setupStatus>>);
    vi.spyOn(catalog, "install").mockImplementation(async () => {
      active = job;
      return { download: job, file: detail.file };
    });
    const cancel = vi.spyOn(api, "setupCancel").mockImplementation(async () => {
      active = { ...job, status: "paused" };
      return { paused: true };
    });
    vi.spyOn(catalog, "assets").mockResolvedValue([style, detail]);
    await request();
    await act(async () => useAssets.getState().cancelDownloads(job, false));
    expect(cancel).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledWith(job.id);

    await act(async () => {
      active = { ...job, id: "later-download", status: "completed" };
      useAssets.getState().seen(active);
    });
    expect(useAssets.getState().finished).toHaveLength(1);
    expect(useCreate.getState().prompt).toBe("My draft");
    expect(useLora.getState().entries).toEqual([]);
  });

  it("leaves the draft and the selected stack alone when the install is refused", async () => {
    const result = waitForInstall();
    useLora.getState().recall({ model: profile.id, loras: [{ asset: "draft-lora", weight: 0.43 }] });
    const draft = useCreate.getState();
    const stack = useLora.getState().entries;
    await request();
    await act(async () => result.reject(new CatalogFailure("key_required", "Add a key.", { source })));
    expect(useAssets.getState().waiting[0]?.problem?.code).toBe("key_required");
    expect(useCreate.getState()).toBe(draft);
    expect(useLora.getState().entries).toBe(stack);
    expect(useStore.getState().section).toBe("models");
  });
});

describe("the find-or-add field", () => {
  it("reads a link to a Civitai model page as that model", () => {
    expect(recognise("https://civitai.com/models/12345/some-name?modelVersionId=9")).toEqual({ kind: "entry", source: "civitai", id: "12345" });
    expect(civitaiLinkOptions("https://civitai.red/models/77/name?modelVersionId=42")).toEqual({ red: true, preferredVersion: "42" });
    expect(civitaiLinkOptions("https://civitai.red.example/models/77")).toEqual({});
    for (const level of [3, 4]) {
      expect(blurRadius(level, 200, true)).toBe(0);
      expect(blurRadius(level, 200, false)).toBeGreaterThan(0);
    }
    expect(recognise(" civitai.red/models/77 ")).toEqual({ kind: "entry", source: "civitai", id: "77" });
    expect(recognise("https://www.civitai.com/models/5")).toEqual({ kind: "entry", source: "civitai", id: "5" });
  });

  it("reads a link to a Hugging Face repository as that repository", () => {
    expect(recognise("https://huggingface.co/krea/Krea-2-Turbo")).toEqual({ kind: "entry", source: "hf", id: "krea/Krea-2-Turbo" });
    expect(recognise("https://huggingface.co/owner/name/tree/main/sub")).toEqual({ kind: "entry", source: "hf", id: "owner/name" });
    expect(recognise("hf.co/owner/name.gguf")).toEqual({ kind: "entry", source: "hf", id: "owner/name.gguf" });
  });

  it("reads owner/name as a Hugging Face id", () => {
    expect(recognise("Qwen/Qwen-Image-2.1")).toEqual({ kind: "entry", source: "hf", id: "Qwen/Qwen-Image-2.1" });
  });

  it("leaves everything else a word", () => {
    for (const word of ["cat", "anime style", "a/b/c", "/name", "owner/", "https://huggingface.co/datasets/owner/name", "https://civitai.com/user/someone", "https://example.com/models/5", "1/2 cup"]) {
      expect(recognise(word), word).toEqual({ kind: "text", text: word.trim() });
    }
  });
});

describe("the search query", () => {
  const filters = { text: " cat ", kind: "lora" as const, families: ["krea2-turbo", "qwen-image-21"], sort: "newest" as const, period: "week" as const };

  it("sends every field the source has", () => {
    const query = new URLSearchParams(searchQuery(civitai, filters, true, "next-1"));
    expect(Object.fromEntries(query)).toEqual({
      source: "civitai", text: "cat", kind: "lora", family: "krea2-turbo,qwen-image-21", sort: "newest", period: "week", adult: "1", cursor: "next-1", limit: String(PAGE_SIZE),
    });
  });

  it("does not send a period or the adult switch to a source without them, nor empty fields", () => {
    const query = new URLSearchParams(searchQuery(hf, { ...filters, text: "", kind: null, families: [] }, true, null));
    expect(Object.fromEntries(query)).toEqual({ source: "hf", sort: "newest", limit: String(PAGE_SIZE) });
    expect(new URLSearchParams(searchQuery(civitai, filters, false, null)).has("adult")).toBe(false);
  });

  it("starts with the program's families, one where the source takes one", () => {
    expect(filtersFor(civitai, ["a", "b"])).toEqual({ text: "", kind: null, families: ["a", "b"], sort: "downloads", period: "all_time" });
    expect(filtersFor(hf, ["a", "b"]).families).toEqual(["a"]);
    expect(familiesFor(hf, [])).toEqual([]);
  });

  it("toggles a family among several, or replaces the only one", () => {
    expect(toggleFamily(civitai, ["a"], "b")).toEqual(["a", "b"]);
    expect(toggleFamily(civitai, ["a", "b"], "a")).toEqual(["b"]);
    expect(toggleFamily(hf, ["a"], "b")).toEqual(["b"]);
    expect(toggleFamily(hf, ["a"], "a")).toEqual([]);
  });
});

describe("tiles", () => {
  it("blurs by the level and the tile size until 18+ is on", () => {
    expect(blurRadius(0, 300, false)).toBe(0);
    expect(blurRadius(3, 300, true)).toBe(0);
    expect(blurRadius(2, 200, false)).toBe(16);
    expect(blurRadius(2, 300, false)).toBeGreaterThan(blurRadius(2, 200, false));
    expect(blurRadius(4, 200, false)).toBeGreaterThan(blurRadius(1, 200, false));
    expect(blurRadius(9, 200, false)).toBe(blurRadius(4, 200, false));
  });

  it("keeps the tile size inside its range", () => {
    expect(clampTile(10)).toBe(TILE_MIN);
    expect(clampTile(9999)).toBe(TILE_MAX);
    expect(clampTile(Number.NaN)).toBe(TILE_DEFAULT);
    expect(clampTile(241.4)).toBe(241);
  });

  it("names a base by the program's family when it is one", () => {
    const families = programFamilies([{ family: "krea2-turbo", name: "Krea 2 Turbo" }, { family: "krea2-turbo", name: "Krea 2 Turbo Q8" }, { family: "qwen-image-21", name: "Qwen-Image 2.1" }]);
    expect(families).toEqual([{ id: "krea2-turbo", name: "Krea 2 Turbo" }, { id: "qwen-image-21", name: "Qwen-Image 2.1" }]);
    expect(baseWord({ base: "Krea 2 Turbo (site)", family: "krea2-turbo" }, families)).toBe("Krea 2 Turbo");
    expect(baseWord({ base: "SDXL 1.0", family: null }, families)).toBe("SDXL 1.0");
    expect(baseWord({ base: null, family: null }, families)).toBeNull();
  });

  it("filters the sets by a word of the name", () => {
    expect(matchesWord("Krea 2 Turbo", " krea ")).toBe(true);
    expect(matchesWord("Krea 2 Turbo", "qwen")).toBe(false);
  });

  it("uses distinct stable covers for model variants before falling back to their family", () => {
    const family = familyCoverUrl("qwen-image-21");
    const turbo = familyCoverUrl("qwen-image-21","qwen-image-21-turbo");
    expect(turbo).toBeTruthy();
    expect(turbo).not.toBe(family);
    expect(familyCoverUrl("qwen-image-21","qwen-image-21-turbo-q8")).toBe(turbo);
    expect(familyCoverUrl("qwen-image-21","custom")).toBe(family);
  });

  it.each(["qwen-image-21-turbo", "qwen-image-21-uncensored"])("keeps %s on a LoRA site without a Civitai base", async family => {
    const prior = useModels.getState();
    const search = vi.spyOn(catalog, "search")
      .mockRejectedValueOnce(new CatalogFailure("unsupported_filter", "unknown base", {}))
      .mockResolvedValue({ items: [], next: null });
    try {
      useModels.setState({ sources: [civitai, hf] });
      expect(await useModels.getState().browseLoras(family)).toBe(true);
      await vi.waitFor(() => expect(useModels.getState().phase).toBe("ready"));
      expect(search).toHaveBeenCalledTimes(2);
      expect(useModels.getState().tab).toBe("hf");
      expect(Object.fromEntries(new URLSearchParams(search.mock.calls[1][0]))).toMatchObject({source: "hf", family, kind: "lora"});
    } finally {
      useModels.setState(prior);
      search.mockRestore();
    }
  });

  it("opens a single LoRA search with the chosen base rather than stale filters", async () => {
    const prior = useModels.getState();
    const search = vi.spyOn(catalog,"search").mockResolvedValue({ items: [], next: null });
    try {
      useModels.setState({sources:[civitai], favouritesOnly:true});
      expect(await useModels.getState().browseLoras("qwen-image-21")).toBe(true);
      expect(search).toHaveBeenCalledTimes(1);
      const query = new URLSearchParams(search.mock.calls[0][0]);
      expect(query.get("kind")).toBe("lora");
      expect(query.get("family")).toBe("qwen-image-21");
    } finally {
      useModels.setState(prior);
      search.mockRestore();
    }
  });

  it("moves the focus by arrows and stays at the edges", () => {
    expect(stepIndex(0, "ArrowRight", 4, 10)).toBe(1);
    expect(stepIndex(1, "ArrowDown", 4, 10)).toBe(5);
    expect(stepIndex(5, "ArrowUp", 4, 10)).toBe(1);
    expect(stepIndex(0, "ArrowLeft", 4, 10)).toBe(0);
    expect(stepIndex(8, "ArrowDown", 4, 10)).toBe(8);
    expect(stepIndex(3, "Enter", 4, 10)).toBeNull();
    expect(stepIndex(0, "ArrowRight", 4, 0)).toBeNull();
  });

  it("writes a site's date in the window's language", () => {
    expect(dateWord("2026-03-05T10:00:00Z", "en")).toContain("2026");
    expect(dateWord("not a date", "en")).toBeNull();
    expect(dateWord(null, "en")).toBeNull();
  });
});

describe("what is installed", () => {
  let made = 0;
  const version = (installed: string | null, family: string | null = "sdxl", base: string | null = null) => ({ id: `v${made++}`, installed, family, base });
  const plain = { ignored: false, earlier: false };

  it("marks the versions the service found in the library and the ones newer than them", () => {
    expect(versionMarks([version(null), version("asset-2"), version(null)])).toEqual([
      { inLibrary: false, newer: true, otherBase: false, ...plain }, { inLibrary: true, newer: false, otherBase: false, ...plain }, { inLibrary: false, newer: false, otherBase: false, ...plain },
    ]);
    expect(versionMarks([version(null), version(null)])).toEqual([{ inLibrary: false, newer: false, otherBase: false, ...plain }, { inLibrary: false, newer: false, otherBase: false, ...plain }]);
  });

  it("marks a newer version for another base apart: it is no update of the installed file", () => {
    const marks = versionMarks([version(null, "flux"), version(null, "sdxl"), version("asset-1", "sdxl"), version(null, "flux")]);
    expect(marks.map((one) => [one.newer, one.otherBase])).toEqual([[false, true], [true, false], [false, false], [false, false]]);
    expect(versionMarks([version(null, null, "Pony"), version("a", null, "SDXL 1.0")])[0]).toEqual({ inLibrary: false, newer: false, otherBase: true, ...plain });
    expect(versionMarks([version(null, null, null), version("a", "sdxl")])[0]).toEqual({ inLibrary: false, newer: true, otherBase: false, ...plain });
    const both = versionMarks([version(null, "flux"), version("f", "flux"), version("s", "sdxl")]);
    expect(both[0]).toEqual({ inLibrary: false, newer: true, otherBase: false, ...plain });
  });

  it("does not offer a version a person ignores, nor any update of an ignored model, and says which versions were downloaded before", () => {
    const versions = [{ ...version(null), id: "12" }, { ...version(null), id: "11" }, { ...version("asset"), id: "10" }, { ...version(null), id: "9" }];
    const list = ["civitai:5:12", "civitai:77", "civitai:5x:11", "hf:5:11"];
    const ignored = ignoredOf(list, { source: "civitai", id: "5" });
    expect([...ignored.versions]).toEqual(["12"]);
    expect(ignored.model).toBe(false);
    expect(ignoredOf(list, { source: "civitai", id: "77" }).model).toBe(true);
    expect(versionMarks(versions, ignored).map((one) => [one.newer, one.ignored])).toEqual([[false, true], [true, false], [false, false], [false, false]]);
    expect(versionMarks(versions, { model: true, versions: new Set() }).some((one) => one.newer || one.otherBase)).toBe(false);
    expect(versionMarks(versions, NOT_IGNORED, earlierOf(["civitai:5:9", "civitai:5:10", "civitai:6:12"], { source: "civitai", id: "5" })).map((one) => one.earlier)).toEqual([false, false, false, true]);
    expect(ignoredModel({ source: "hf", id: "o/n" })).toBe("hf:o/n");
    expect(ignoredVersion({ source: "hf", id: "o/n" }, "main")).toBe("hf:o/n:main");
  });

  it("names the installed files a version replaces: the older versions of its base", () => {
    const versions = [{ ...version(null, "sdxl"), id: "4" }, { ...version("flux-file", "flux"), id: "3" }, { ...version("old", "sdxl"), id: "2" }, { ...version("old", "sdxl"), id: "1" }];
    expect(replacedBy(versions, "4")).toEqual(["old"]);
    expect(replacedBy(versions, "2")).toEqual(["old"]);
    expect(replacedBy(versions, "1")).toEqual([]);
    expect(replacedBy(versions, "none")).toEqual([]);
  });

  const card = (installed: string | null = null) => ({ source: "civitai", id: "5", installed });
  const owned = (id: string, sha256: string, origin: { entry: string; version: string } | null, family: string | null = null) =>
    ({ id, sha256, family, base: null, origin: origin ? { source: "civitai", file: "f", url: "u", ...origin } : null });
  const listed = (id: string, hashes: string[] = [], family: string | null = null, base: string | null = null) => ({ version: id, family, base, hashes, quants: [] });

  it("trusts a card's own mark only until the library is read", () => {
    expect(cardAsset(card("a"), null)).toBe("a");
    expect(cardAsset(card(), null)).toBeNull();
  });

  it("frames a tile whose file was installed after the search, by the page the file came from", () => {
    expect(tileMark(card(), [], undefined)).toBeNull();
    const library = [owned("a", "aa", { entry: "5", version: "9" })];
    expect(cardAsset(card(), library)).toBe("a");
    expect(tileMark(card(), library, undefined)).toBe("installed");
    expect(cardAsset({ source: "hf", id: "5", installed: null }, library)).toBeNull();
  });

  it("drops the frame of a tile whose file was deleted after the search", () => {
    expect(cardAsset(card("a"), [])).toBeNull();
    expect(tileMark(card("a"), [], [listed("9")])).toBeNull();
    expect(tileMark(card("a"), [owned("b", "bb", { entry: "6", version: "1" })], undefined)).toBeNull();
  });

  it("frames a tile as outdated once its page names a newer version than the installed file's", () => {
    const old = [owned("a", "aa", { entry: "5", version: "8" })];
    expect(tileMark(card("a"), old, undefined)).toBe("installed");
    expect(tileMark(card("a"), old, [listed("9", ["cc"]), listed("8", ["aa"])])).toBe("outdated");
    expect(tileMark(card("a"), old, [listed("9", ["cc"])])).toBe("outdated");
    expect(tileMark(card("a"), old, [listed("8")])).toBe("installed");
    expect(tileMark(card("a"), [...old, owned("n", "cc", { entry: "5", version: "9" })], [listed("9", ["cc"]), listed("8", ["aa"])])).toBe("installed");
  });

  it("compares a file found by its hash with the page's hashes, and claims nothing when there are none", () => {
    const byHash = [owned("a", "AA", null)];
    expect(tileMark(card("a"), byHash, [listed("9", ["aa"])])).toBe("installed");
    expect(tileMark(card("a"), byHash, [listed("9", ["cc"])])).toBe("outdated");
    expect(tileMark(card("a"), byHash, [listed("9", ["cc"]), listed("8", ["aa"])])).toBe("outdated");
    expect(tileMark(card("a"), byHash, [listed("9")])).toBe("installed");
  });

  it("does not call an installed file outdated for a newer version of another base", () => {
    const sdxl = [owned("a", "aa", { entry: "5", version: "8" }, "sdxl")];
    const page = [listed("10", ["ff"], "flux"), listed("8", ["aa"], "sdxl")];
    expect(tileMark(card("a"), sdxl, page)).toBe("otherBase");
    expect(tileMark(card("a"), sdxl, [listed("10", ["ff"], "flux"), listed("9", ["cc"], "sdxl"), listed("8", ["aa"], "sdxl")])).toBe("outdated");
    expect(tileMark(card("a"), [...sdxl, owned("f", "ff", { entry: "5", version: "10" }, "flux")], page)).toBe("installed");
  });

  it("does not frame a tile as outdated for versions a person ignores, nor at all for an ignored model", () => {
    const sdxl = [owned("a", "aa", { entry: "5", version: "8" }, "sdxl")];
    const page = [listed("10", ["ff"], "flux"), listed("9", ["cc"], "sdxl"), listed("8", ["aa"], "sdxl")];
    expect(tileMark(card("a"), sdxl, page)).toBe("outdated");
    expect(tileMark(card("a"), sdxl, page, { model: false, versions: new Set(["9"]) })).toBe("otherBase");
    expect(tileMark(card("a"), sdxl, page, { model: false, versions: new Set(["9", "10"]) })).toBe("installed");
    expect(tileMark(card("a"), sdxl, page, { model: true, versions: new Set() })).toBe("installed");
    expect(tileMark(card(), [], page, { model: true, versions: new Set() })).toBeNull();
  });

  it("takes the base of an installed file from its version on the page, else from the file itself", () => {
    const page = [listed("10", ["ff"], "flux"), listed("8", ["aa"], "sdxl")];
    expect(tileMark(card("a"), [owned("a", "aa", null, "flux")], page)).toBe("otherBase");
    expect(tileMark(card("a"), [owned("a", "zz", { entry: "5", version: "7" }, "sdxl")], page)).toBe("outdated");
    expect(tileMark(card("a"), [owned("a", "zz", { entry: "5", version: "7" }, "pony")], page)).toBe("otherBase");
    expect(tileMark(card("a"), [owned("a", "zz", { entry: "5", version: "7" }, null)], page)).toBe("outdated");
  });

  it("compares the site's words for the base only where no family is known, and only for a file that came from the page", () => {
    const page = [listed("10", ["ff"], null, "Pony"), listed("8", ["aa"], null, "SDXL 1.0")];
    const worded = (origin: { entry: string; version: string } | null, base: string) => [{ ...owned("a", "zz", origin), base }];
    expect(tileMark(card("a"), worded({ entry: "5", version: "7" }, "SDXL 1.0"), page)).toBe("outdated");
    expect(tileMark(card("a"), worded({ entry: "5", version: "7" }, "Illustrious"), page)).toBe("otherBase");
    expect(tileMark(card("a"), worded(null, "sd_xl_base_1.0"), page)).toBe("outdated");
    expect(tileMark(card("a"), [owned("a", "aa", null)], page)).toBe("otherBase");
  });

  it("reads the versions of a page: the id, the base, the hashes and the quants each one's files state", () => {
    expect(lineageOf([])).toEqual([]);
    const versions = [
      { id: "9", family: "flux", base: "Flux.1 D", files: [{ sha256: "AB", quant: "Q4_K_M" }, { sha256: null, quant: "Q4_K_M" }, { sha256: "ef", quant: "FP8" }] },
      { id: "8", family: null, base: "Pony", files: [{ sha256: "cd", quant: null }] },
    ] as Version[];
    expect(lineageOf(versions)).toEqual([
      { version: "9", family: "flux", base: "Flux.1 D", hashes: ["ab", "ef"], quants: ["Q4_K_M", "FP8"] }, { version: "8", family: null, base: "Pony", hashes: ["cd"], quants: [] },
    ]);
    expect(tileQuants(lineageOf(versions))).toEqual(["Q4_K_M", "FP8"]);
    expect(tileQuants(undefined)).toEqual([]);
  });

  it("shows the download a person did not set aside, and none that is over", () => {
    const stopped = { id: "j1", status: "paused" } as DownloadJob;
    expect(shownJob(stopped, null)).toBe(stopped);
    expect(shownJob(stopped, "j1")).toBeNull();
    expect(shownJob(stopped, "j0")).toBe(stopped);
    const again = { id: "j1", status: "downloading" } as DownloadJob;
    expect(shownJob(again, "j1")).toBe(again);
    expect(shownJob({ id: "j1", status: "completed" } as DownloadJob, null)).toBeNull();
    expect(shownJob(null, null)).toBeNull();
    expect(shownJob(undefined, "j1")).toBeNull();
  });

  it("orders and filters the installed files, without the ones being deleted", () => {
    const asset = (id: string, name: string, kind: Kind, bytes: number, installed_at: number | null) => ({ id, name, kind, bytes, installed_at }) as Asset;
    const all = [asset("a", "Beta", "lora", 10, 100), asset("b", "alpha", "lora", 30, 300), asset("c", "Gamma", "checkpoint", 20, null)];
    const ids = (found: Asset[]) => found.map((one) => one.id);
    expect(ids(shownAssets([...all], null, "", "date", new Set()))).toEqual(["b", "a", "c"]);
    expect(ids(shownAssets([...all], null, "", "name", new Set()))).toEqual(["b", "a", "c"]);
    expect(ids(shownAssets([...all], null, "", "size", new Set()))).toEqual(["b", "c", "a"]);
    expect(ids(shownAssets([...all], "lora", "", "size", new Set()))).toEqual(["b", "a"]);
    expect(ids(shownAssets([...all], null, " ALP ", "date", new Set()))).toEqual(["b"]);
    expect(ids(shownAssets([...all], null, "", "date", new Set(["b"])))).toEqual(["a", "c"]);
  });
});

describe("installed duplicate counts", () => {
  it("counts distinct indexed paths for each nonempty digest, excluding staged rows", () => {
    const digest = "a".repeat(64);
    const singleton = "b".repeat(64);
    const assets = [
      { id: "first", sha256: digest, file: "models/a", copies: ["models/b", "models/b", "models/a", ""] },
      { id: "second", sha256: digest, file: "models/b", copies: ["models/c"] },
      { id: "staged", sha256: digest, file: "models/d", copies: ["models/e"] },
      { id: "single", sha256: singleton, file: "models/f", copies: ["models/f"] },
      { id: "missing", sha256: "", file: "models/g", copies: ["models/h"] },
    ];
    expect(duplicateCopyCounts(assets, new Set(["staged"]))).toEqual(new Map([[digest, 3]]));
    expect(duplicateCopyCounts(assets.slice(0, 1), new Set())).toEqual(new Map([[digest, 2]]));
  });
});

describe("the base filter of a site", () => {
  const set = (family: string, engine: string, place: "local" | "cloud" = "local") => ({ family, name: family.toUpperCase(), engine, place });

  it("offers the families of the local sets and never the test engine's", () => {
    const sets = [set("krea2-turbo", "sdcpp"), set("mock", "mock"), set("qwen-image-21", "sdcpp"), set("gpt-image", "openrouter", "cloud")];
    expect(siteFamilies(sets).map((family) => family.id)).toEqual(["krea2-turbo", "qwen-image-21"]);
    expect(programFamilies(sets).map((family) => family.id)).toContain("mock");
  });

  it("starts a site's filters without the test family", () => {
    const families = siteFamilies([set("mock", "mock"), set("krea2-turbo", "sdcpp")]).map((family) => family.id);
    expect(filtersFor(civitai, families).families).toEqual(["krea2-turbo"]);
    expect(searchQuery(civitai, filtersFor(civitai, families), false, null)).not.toContain("mock");
    expect(filtersFor(civitai, siteFamilies([set("mock", "mock")]).map((family) => family.id)).families).toEqual([]);
  });
});

describe("the filters a person left", () => {
  it("come back when every value still exists, without the search word", () => {
    const kept = { text: "cat", kind: "lora", families: ["krea2-turbo", "gone"], sort: "newest", period: "week" };
    expect(keptFilters(kept, civitai, ["krea2-turbo", "qwen-image-21"])).toEqual({ text: "", kind: "lora", families: ["krea2-turbo"], sort: "newest", period: "week" });
    expect(keptFilters({ ...kept, kind: null, families: ["a", "b"] }, hf, ["a", "b"])).toEqual({ text: "", kind: null, families: ["a"], sort: "newest", period: "week" });
  });

  it("are dropped when a value is no longer offered or nothing was kept", () => {
    expect(keptFilters({ kind: null, families: [], sort: "rating", period: "week" }, hf, [])).toBeNull();
    expect(keptFilters({ kind: "poster", families: [], sort: "newest", period: "week" }, hf, [])).toBeNull();
    expect(keptFilters({ kind: null, families: "all", sort: "newest", period: "week" }, hf, [])).toBeNull();
    expect(keptFilters(undefined, hf, [])).toBeNull();
    expect(keptFilters("text", hf, [])).toBeNull();
  });

  it("hide the installed, the early access and the paid cards on request", () => {
    const cards = [
      { source: "civitai", id: "1", installed: "a", access: { kind: "open" as const } }, { source: "civitai", id: "2", installed: null, access: { kind: "early_access" as const, until: null } },
      { source: "civitai", id: "3", installed: null, access: { kind: "paid" as const } }, { source: "civitai", id: "4", installed: null, access: null },
    ];
    const ids = (hide: { installed: boolean; early: boolean; paid: boolean }, library: Owned = null) => shownCards(cards, { ...hide, banned: true }, library).map((card) => card.id);
    expect(ids({ installed: false, early: false, paid: false })).toEqual(["1", "2", "3", "4"]);
    expect(ids({ installed: true, early: false, paid: false })).toEqual(["2", "3", "4"]);
    expect(ids({ installed: false, early: true, paid: true })).toEqual(["1", "4"]);
  });

  it("hide as installed what the library has now, not what the search said", () => {
    const cards = [{ source: "civitai", id: "1", installed: "a", access: null }, { source: "civitai", id: "2", installed: null, access: null }];
    const hide = { installed: true, early: false, paid: false, banned: true };
    const library = [{ id: "z", sha256: "zz", family: null, base: null, origin: { source: "civitai", entry: "2", version: "1", file: "f", url: "u" } }];
    expect(shownCards(cards, hide, library).map((one) => one.id)).toEqual(["1"]);
    expect(shownCards(cards, hide, []).map((one) => one.id)).toEqual(["1", "2"]);
  });

  it("hide the models of the authors a person banned, on their site only, while that switch is on", () => {
    const cards = [
      { source: "civitai", id: "1", installed: null, access: null, author: "Spammer" }, { source: "civitai", id: "2", installed: null, access: null, author: "Fine" },
      { source: "hf", id: "3", installed: null, access: null, author: "spammer" }, { source: "civitai", id: "4", installed: null, access: null, author: null },
    ];
    const banned = [authorKey("civitai", " SPAMMER ")];
    expect(banned).toEqual(["civitai:spammer"]);
    const hide = { installed: false, early: false, paid: false, banned: true };
    expect(shownCards(cards, hide, [], banned).map((one) => one.id)).toEqual(["2", "3", "4"]);
    expect(shownCards(cards, { ...hide, banned: false }, [], banned).map((one) => one.id)).toEqual(["1", "2", "3", "4"]);
    expect(shownCards(cards, hide, []).map((one) => one.id)).toEqual(["1", "2", "3", "4"]);
  });

  it("keep what is hidden with the banned authors hidden unless a person switched that off", () => {
    expect(keptHide(null)).toEqual({ installed: false, early: false, paid: false, banned: true });
    expect(keptHide({ installed: true, paid: "yes" })).toEqual({ installed: true, early: false, paid: false, banned: true });
    expect(keptHide({ banned: false })).toMatchObject({ banned: false });
    expect(keptWords(["a", 5, "", "a", "b", null])).toEqual(["a", "b"]);
    expect(keptWords("text")).toEqual([]);
  });

  it("keep a favourite with its card and show the favourites of a site without a search", () => {
    const card = (id: string, patch: object = {}) => ({
      source: "civitai", id, name: `Model ${id}`, author: "Ann", kind: "lora", sub_kind: null, base: "SDXL 1.0", family: "sdxl", adult_level: 0,
      cover: { url: "c", width: 1, height: 2, kind: "image", preview_url: null, adult_level: 0 }, downloads: 5, likes: null, updated: null, access: { kind: "paid" }, url: `https://site/${id}`, installed: "asset", ...patch,
    }) as Card;
    const kept = favouriteOf(card("1"));
    expect(kept).toMatchObject({ id: "1", access: null, installed: null, cover: { url: "c" } });
    const read = keptFavourites(JSON.parse(JSON.stringify([kept, kept, { source: "civitai", id: "2" }, "text", { ...card("3"), kind: "weird" }, { ...card("4"), cover: { url: 5 } }])));
    expect(read.map((one) => [one.id, one.cover?.url ?? null])).toEqual([["1", "c"], ["4", null]]);
    expect(keptFavourites(null)).toEqual([]);
    const all = [card("1"), card("2", { kind: "checkpoint", name: "Big" }), card("3", { source: "hf", author: "Bob" })];
    expect(favouriteCards(all, "civitai", { text: "", kind: null }).map((one) => one.id)).toEqual(["1", "2"]);
    expect(favouriteCards(all, "civitai", { text: "", kind: "lora" }).map((one) => one.id)).toEqual(["1"]);
    expect(favouriteCards(all, "civitai", { text: "big", kind: null }).map((one) => one.id)).toEqual(["2"]);
    expect(favouriteCards(all, "hf", { text: "bob", kind: null }).map((one) => one.id)).toEqual(["3"]);
  });

  it("narrow the installed files to the ones that suit a family", () => {
    const asset = (id: string, family: string | null) => ({ id, name: id, kind: "lora", bytes: 1, installed_at: 1, family }) as Asset;
    const all = [asset("a", "krea2-turbo"), asset("b", "qwen-image-21"), asset("c", null)];
    expect(shownAssets([...all], null, "", "name", new Set(), "krea2-turbo").map((one) => one.id)).toEqual(["a", "c"]);
    expect(shownAssets([...all], null, "", "name", new Set(), null).map((one) => one.id)).toEqual(["a", "b", "c"]);
  });
});

describe("the keys of the grid before a tile has the focus", () => {
  const screen = document.createElement("div");
  const body = document.createElement("div");
  screen.append(body);
  const inside = (html: string): Element => {
    const box = document.createElement("div");
    box.innerHTML = html;
    screen.append(box);
    return box.querySelector("[data-at]") as Element;
  };

  it("takes the arrows and Enter when the focus is on nothing", () => {
    for (const key of ["ArrowDown", "ArrowLeft", "Enter"]) {
      expect(gridTakes(key, null, screen, body), key).toBe(true);
      expect(gridTakes(key, document.body, screen, body), key).toBe(true);
      expect(gridTakes(key, body, screen, body), key).toBe(true);
    }
    expect(gridTakes("a", document.body, screen, body)).toBe(false);
  });

  it("takes the arrows from a button of the screen but leaves it its Enter, and leaves a tab its left and right", () => {
    const button = inside("<button data-at></button>");
    expect(gridTakes("ArrowRight", button, screen, body)).toBe(true);
    expect(gridTakes("Enter", button, screen, body)).toBe(false);
    const tab = inside('<button role="tab" data-at></button>');
    expect(gridTakes("ArrowDown", tab, screen, body)).toBe(true);
    expect(gridTakes("ArrowRight", tab, screen, body)).toBe(false);
  });

  it("leaves every key to a field, a list, a slider and a tile", () => {
    for (const html of ['<input data-at type="range">', "<select data-at></select>", "<textarea data-at></textarea>", '<button data-tile="x" data-at></button>', '<div data-tile="x"><button data-at></button></div>', "<details><summary data-at></summary></details>", '<div role="menu"><button data-at></button></div>']) {
      expect(gridTakes("ArrowDown", inside(html), screen, body), html).toBe(false);
    }
  });

  it("takes nothing from a button outside the screen or inside a dialog", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    expect(gridTakes("ArrowDown", outside, screen, body)).toBe(false);
    expect(gridTakes("ArrowDown", inside('<div role="alertdialog"><button data-at></button></div>'), screen, body)).toBe(false);
    expect(gridTakes("ArrowDown", inside('<aside role="dialog"><button data-at></button></aside>'), screen, body)).toBe(false);
    expect(gridTakes("ArrowDown", outside, null, body)).toBe(false);
    outside.remove();
  });
});

describe("a pasted address", () => {
  it("opens a link that came at once and never one that is being typed", () => {
    const link = "civitai.com/models/12345";
    let before = "";
    for (const letter of link) {
      expect(linkArrived(before, before + letter), before + letter).toBe(false);
      before += letter;
    }
    expect(linkArrived("", link)).toBe(true);
    expect(linkArrived("cat", "https://huggingface.co/owner/name")).toBe(true);
    expect(linkArrived("", "owner/name")).toBe(false);
    expect(linkArrived("", "two words")).toBe(false);
  });

  it("tells an address from a word and from an id being typed", () => {
    expect(isLink(" https://civitai.com/models/5 ")).toBe(true);
    expect(isLink("huggingface.co/owner/name")).toBe(true);
    expect(isLink("owner/name")).toBe(false);
    expect(isLink("cat")).toBe(false);
  });
});

describe("a description of a site", () => {
  it("drops the front matter, the tags and the marks of Markdown and keeps the words", () => {
    const raw = "---\nlicense: mit\ntags:\n- lora\n---\n# Krea LoRA\n\n<p align=\"center\"><img src=\"x.png\"></p>\n\nA **bold** and *soft* style, see [the guide](https://example.com).\n\n![sample](a.png)\n\n```\ntrigger: krea\n```\n<!-- hidden -->";
    expect(plainText(raw)).toBe("Krea LoRA\n\nA bold and soft style, see the guide.\n\ntrigger: krea");
  });

  it("turns the breaks and the entities of HTML into text and runs no tag", () => {
    expect(plainText("<p>one &amp; two</p><p>three<br>four &lt;b&gt;</p><script>alert(1)</script>")).toBe("one & two\nthree\nfour <b>");
    expect(plainText("plain words_with_underscores and 2 * 3 * 4")).toBe("plain words_with_underscores and 2 * 3 * 4");
    expect(plainText("&#8212; &#99999999999;")).toBe("— &#99999999999;");
  });
});

describe("the grid that draws only what is near", () => {
  it("counts the columns of a width", () => {
    expect(columnsFor(0, 220, 12)).toBe(1);
    expect(columnsFor(220, 220, 12)).toBe(1);
    expect(columnsFor(452, 220, 12)).toBe(2);
    expect(columnsFor(1000, 220, 12)).toBe(4);
  });

  it("draws the rows in view with spare ones and keeps the height of the rest", () => {
    expect(rowsShown(0, 4, 300, 12, 0, 600)).toEqual({ first: 0, last: -1, before: 0, after: 0 });
    expect(rowsShown(4000, 4, 300, 12, 0, 600)).toEqual({ first: 0, last: 3, before: 0, after: 996 * 312 });
    expect(rowsShown(4000, 4, 300, 12, 31200, 600)).toEqual({ first: 98, last: 103, before: 98 * 312, after: 896 * 312 });
    expect(rowsShown(10, 4, 300, 12, 99999, 600)).toEqual({ first: 2, last: 2, before: 624, after: 0 });
  });
});

describe("the downloads", () => {
  const job = (status: DownloadJob["status"], downloaded: number, total: number, speedBps = 0, ids = ["krea2"]) => ({ id: "j1", ids, status, downloaded, total, speedBps });
  const FILE = "catalog:hf:owner/name:main:lora.safetensors";

  it("names a file's download as the downloader does", () => {
    expect(fileJobId({ source: "civitai", entry: "5", version: "9", file: "a.safetensors" })).toBe("catalog:civitai:5:9:a.safetensors");
  });

  it("sums the running download and the waiting files against the free space", () => {
    expect(downloadsSum(job("downloading", 40, 100, 7), [{ bytes: 50 }, { bytes: 25 }], 1000)).toEqual({ count: 3, total: 175, done: 40, left: 135, speed: 7, free: 1000, short: 0 });
    expect(downloadsSum(job("paused", 40, 100, 7), [], 10)).toEqual({ count: 1, total: 100, done: 40, left: 60, speed: 0, free: 10, short: 50 });
    expect(downloadsSum(job("completed", 100, 100), [{ bytes: 50 }], null)).toEqual({ count: 1, total: 50, done: 0, left: 50, speed: 0, free: null, short: 0 });
    expect(downloadsSum(null, [], 5).count).toBe(0);
  });

  it("starts the next file only when no download would be replaced", () => {
    expect(downloaderFree(null, null)).toBe(true);
    expect(downloaderFree(job("completed", 1, 1), null)).toBe(true);
    expect(downloaderFree(job("downloading", 0, 1), null)).toBe(false);
    expect(downloaderFree(job("paused", 0, 1), null)).toBe(false);
    expect(downloaderFree(job("failed", 0, 1), null)).toBe(false);
    expect(downloaderFree(job("failed", 0, 1), "j1")).toBe(true);
    expect(downloaderFree(job("downloading", 0, 1), "j1")).toBe(false);
  });

  it("does not hold the queue behind a site's file that failed: that file is a row of the queue, not the downloader's", () => {
    const failed = job("failed", 10, 100, 0, [FILE]);
    expect(failedFile(failed)).toBe(true);
    expect(failedFile(job("failed", 0, 1))).toBe(false);
    expect(failedFile(job("paused", 0, 1, 0, [FILE]))).toBe(false);
    expect(downloaderFree(failed, null)).toBe(true);
    expect(downloaderFree(job("paused", 10, 100, 0, [FILE]), null)).toBe(false);
    expect(shownJob(failed, null)).toBeNull();
    const parts = job("failed", 0, 1);
    expect(shownJob(parts, null)).toBe(parts);
    const row = failedRow({ ...failed, label: "Model · lora.safetensors", errorCode: "http_status", error: " 403 " }, undefined);
    expect(downloadsSum(shownJob(failed, null), row ? [row] : [], null)).toMatchObject({ count: 0, total: 0, done: 0 });
  });

  it("reads the file of a download from its id, and none from a download of the program's parts", () => {
    expect(askOfJob(FILE)).toEqual({ source: "hf", entry: "owner/name", version: "main", file: "lora.safetensors" });
    expect(askOfJob("catalog:civitai:5:9:folder/a:b.safetensors")?.file).toBe("folder/a:b.safetensors");
    expect(askOfJob("krea2")).toBeNull();
    expect(askOfJob("")).toBeNull();
  });

  it("makes the queue's row of a failed download: with the question it was started from, or with what its id says", () => {
    const failed = { ids: [FILE], label: "Model · lora.safetensors", total: 100, downloaded: 40, errorCode: "http_status", error: " 403 Forbidden " };
    expect(failedRow(failed, undefined)).toEqual({
      ask: { source: "hf", entry: "owner/name", version: "main", file: "lora.safetensors", adult: false, accept_unverified: false },
      name: "Model · lora.safetensors", bytes: 100, url: null, ran: true, part: 40, old: [], then: "ask",
      problem: { code: "http_status", text: "403 Forbidden", seconds: null, keyOf: null, url: null },
    });
    const had = { ask: { source: "hf", entry: "owner/name", version: "main", file: "lora.safetensors", adult: true, accept_unverified: true }, name: "Mine", bytes: 90, url: "https://site/model", problem: null, ran: false, part: 0, old: ["older"], then: "bin" as const };
    expect(failedRow({ ...failed, error: null, errorCode: null }, had)).toEqual({ ...had, ran: true, part: 40, problem: { code: null, text: null, seconds: null, keyOf: null, url: "https://site/model" } });
    expect(failedRow({ ...failed, ids: ["krea2"] }, undefined)).toBeNull();
    expect(failedRow({ ...failed, label: null }, undefined)?.name).toBe("lora.safetensors");
  });

  it("puts a row in place of the row of the same file, or at the end of the queue", () => {
    const row = (file: string, name: string) => ({ ask: { source: "hf", entry: "o/n", version: "main", file, adult: false, accept_unverified: false }, name, bytes: 1, url: null, problem: null, ran: false, part: 0, old: [], then: "ask" as const });
    expect(withRow([row("a", "A"), row("b", "B")], row("a", "A2")).map((one) => one.name)).toEqual(["A2", "B"]);
    expect(withRow([row("a", "A")], row("c", "C")).map((one) => one.name)).toEqual(["A", "C"]);
  });

  it("reads the queue kept across a restart and leaves out what is not a row of it", () => {
    const ask = { source: "hf", entry: "o/n", version: "main", file: "a.safetensors", adult: true, accept_unverified: false };
    const good = { ask, name: "A", bytes: 5, url: "https://site/a", ran: true, part: 3, old: ["older"], then: "bin", problem: { code: "network", text: "reset", seconds: null, keyOf: null, url: null } };
    const kept = JSON.parse(JSON.stringify([good, { ask, name: "B", bytes: 0 }, { ask: { ...ask, file: "" }, name: "C", bytes: 1 }, { name: "D", bytes: 1 }, "text", null, { ask, name: "E", bytes: -1 }])) as unknown;
    expect(keptQueue(kept)).toEqual([good, { ask, name: "B", bytes: 0, url: null, ran: false, part: 0, old: [], then: "ask", problem: null }]);
    expect(keptQueue({ waiting: [] })).toEqual([]);
    expect(keptQueue(null)).toEqual([]);
  });

  it("does not count a refused or failed file in the sum, nor weigh it against the disk", () => {
    const problem = { code: "http_status", text: null, seconds: null, keyOf: null, url: null };
    expect(downloadsSum(job("downloading", 40, 100, 7), [{ bytes: 50, problem: null }, { bytes: 900, problem }], 200)).toEqual({ count: 2, total: 150, done: 40, left: 110, speed: 7, free: 200, short: 0 });
    expect(downloadsSum(null, [{ bytes: 900, problem }], 10)).toMatchObject({ count: 0, total: 0, short: 0 });
  });

  it("makes the row of a finished download from the row it was started from, or from what its id says", () => {
    const ask = { source: "hf", entry: "o/n", version: "main", file: "a.safetensors", adult: true, accept_unverified: false };
    const had = { ask, name: "Mine", bytes: 90, url: null, problem: null, ran: false, part: 0, old: ["older"], then: "bin" as const };
    expect(finishedRow(FILE, had, { label: "Label", total: 100 }, "models/lora/a.safetensors")).toEqual({
      ask: { source: "hf", entry: "o/n", version: "main", file: "a.safetensors" }, name: "Mine", bytes: 90, path: "models/lora/a.safetensors", old: ["older"], then: "bin",
    });
    expect(finishedRow(FILE, null, { label: "Model · lora.safetensors", total: 100 }, null)).toEqual({
      ask: { source: "hf", entry: "owner/name", version: "main", file: "lora.safetensors" }, name: "Model · lora.safetensors", bytes: 100, path: null, old: [], then: "ask",
    });
    expect(finishedRow("krea2", null, { label: null, total: 1 }, null)).toBeNull();
    expect(earlierKey(ask)).toBe("hf:o/n:main");
  });

  it("keeps the finished rows newest last, one for a file, and reads them back across a restart", () => {
    const row = (file: string, name: string) => ({ ask: { source: "hf", entry: "o/n", version: "main", file }, name, bytes: 1, path: null, old: [], then: "ask" as const });
    expect(withFinished([row("a", "A"), row("b", "B")], row("a", "A2")).map((one) => one.name)).toEqual(["B", "A2"]);
    const good = { ...row("a", "A"), path: "models/a", old: ["x"], then: "keep" };
    const kept = JSON.parse(JSON.stringify([good, { ask: { source: "hf", entry: "o/n", version: "main", file: "b" }, name: "B" }, { ask: { source: "hf" }, name: "C" }, "text", null, { name: "D" }])) as unknown;
    expect(keptFinished(kept)).toEqual([good, { ...row("b", "B") , bytes: 0 }]);
    expect(keptFinished("text")).toEqual([]);
  });

  it("finds the file a finished download became and the old files its row still asks about", () => {
    const made = { id: "new", origin: { source: "hf", entry: "o/n", version: "main", file: "a", url: "u" } } as Asset;
    const other = { id: "old", origin: null } as Asset;
    expect(assetOf({ source: "hf", entry: "o/n", version: "main", file: "a" }, [other, made])).toBe(made);
    expect(assetOf({ source: "hf", entry: "o/n", version: "v2", file: "a" }, [other, made])).toBeNull();
    expect(oldFiles({ old: ["old", "gone"] }, [other, made])).toEqual([other]);
  });

  it("says in the window's frame what runs, what waits, what needs a person and what was downloaded", () => {
    const problem = { code: "network", text: null, seconds: null, keyOf: null, url: null };
    expect(downloadsMark(null, null, [], 0, false)).toBeNull();
    expect(downloadsMark(job("completed", 1, 1), null, [], 0, false)).toBeNull();
    expect(downloadsMark(job("downloading", 25, 100), null, [{ problem: null }, { problem }], 3, false)).toEqual({ running: true, pct: 25, queued: 1, attention: 1, stopped: false, done: 3 });
    expect(downloadsMark(job("downloading", 5, 0), null, [], 0, false)).toMatchObject({ running: true, pct: null });
    expect(downloadsMark(job("paused", 1, 2), null, [], 0, false)).toMatchObject({ running: false, stopped: true, attention: 0 });
    expect(downloadsMark(job("paused", 1, 2), "j1", [], 0, false)).toBeNull();
    expect(downloadsMark(job("interrupted", 1, 2), null, [], 0, false)).toMatchObject({ stopped: false, attention: 1 });
    expect(downloadsMark(job("failed", 0, 1), null, [], 0, true)).toMatchObject({ attention: 2 });
    expect(downloadsMark(job("failed", 0, 1, 0, [FILE]), null, [{ problem }], 0, false)).toMatchObject({ attention: 1 });
    expect(downloadsMark(null, null, [], 2, false)).toEqual({ running: false, pct: null, queued: 0, attention: 0, stopped: false, done: 2 });
  });

  it("counts the installs Home's empty library sends to Models: refused or failed files in the queue and a failed or interrupted job", () => {
    const problem = { code: "network", text: null, seconds: null, keyOf: null, url: null };
    const waiting = [{ problem }, { problem: null }, { problem: { ...problem, code: "lost" } }];
    expect(failedDownloads(null, null, [])).toBe(0);
    expect(failedDownloads(job("downloading", 1, 2), null, waiting)).toBe(2);
    expect(failedDownloads(job("failed", 0, 1), null, waiting)).toBe(3);
    expect(failedDownloads(job("interrupted", 1, 2), null, [])).toBe(1);
    expect(failedDownloads(job("interrupted", 1, 2), "j1", [])).toBe(0);
    expect(failedDownloads(job("failed", 0, 1, 0, [FILE]), null, [{ problem }])).toBe(1);
    expect(failedDownloads(job("failed", 0, 1), null, waiting)).toBe(downloadsMark(job("failed", 0, 1), null, waiting, 0, false)?.attention);
  });

  it("knows before a download what cannot be checked, whether a key is missing and whether the disk has room", () => {
    const file = { bytes: 100, sha256: "ab", needs_key: true };
    expect(installCheck(file, { key_set: true }, 500)).toEqual({ missing: [], needsKey: false, short: 0 });
    expect(installCheck(file, { key_set: false }, 60)).toEqual({ missing: [], needsKey: true, short: 40 });
    expect(installCheck({ bytes: 0, sha256: null, needs_key: null }, undefined, null)).toEqual({ missing: ["size", "sha256"], needsKey: false, short: 0 });
  });
});

describe("the deletion of a file", () => {
  it("arms the Delete button a second and a half after the question appears", () => {
    expect(DELETE_ARM_MS).toBe(1500);
    expect(deleteArmsIn(1000, 1000)).toBe(1500);
    expect(deleteArmsIn(1000, 2499)).toBe(1);
    expect(deleteArmsIn(1000, 2500)).toBe(0);
    expect(deleteArmsIn(1000, 9000)).toBe(0);
  });

  it("sends a deletion only when the time of Undo is out", () => {
    const staged = [{ asset: { id: "a" } as Asset, at: 1000 }, { asset: { id: "b" } as Asset, at: 5000 }];
    expect(UNDO_MS).toBeGreaterThanOrEqual(6000);
    expect(dueDeletes(staged, 1000 + UNDO_MS - 1)).toEqual([]);
    expect(dueDeletes(staged, 1000 + UNDO_MS).map((one) => one.asset.id)).toEqual(["a"]);
    expect(dueDeletes(staged, Infinity).map((one) => one.asset.id)).toEqual(["a", "b"]);
  });
});

describe("the LoRAs of an example", () => {
  it("lists the named LoRAs once each with their weights", () => {
    expect(exampleLoras(example({ params: { loras: [{ name: " Detail ", weight: 0.8 }, { name: "detail", weight: 1 }, { name: "" }, null, { name: "Glow", weight: "x" }] } }))).toEqual([
      { name: "Detail", weight: 0.8 }, { name: "Glow", weight: null },
    ]);
    expect(exampleLoras(example({ params: {} }))).toEqual([]);
  });

  it("takes the one LoRA with exactly the name and no near one", () => {
    const cards = [{ name: "Detail Tweaker", kind: "lora" as const }, { name: "detail", kind: "lora" as const }, { name: "Detail", kind: "checkpoint" as const }];
    expect(loraCard(" DETAIL ", cards)).toBe(cards[1]);
    expect(loraCard("Detail Tweak", cards)).toBeNull();
    expect(loraCard("detail", [...cards, { name: "Detail", kind: "lora" as const }])).toBeNull();
  });

  it("takes the primary file of a version, else the first", () => {
    expect(primaryFile([{ primary: false, name: "a" }, { primary: true, name: "b" }])).toMatchObject({ name: "b" });
    expect(primaryFile([{ primary: false, name: "a" }])).toMatchObject({ name: "a" });
    expect(primaryFile([])).toBeNull();
  });
});

describe("an example into the generator", () => {
  it("carries the prompt, the negative, the size, the steps and the seed", () => {
    const recipe = exampleRecipe(example({ prompt: " a cat ", negative: " blurry ", params: { size: "1024x1536", steps: 30, seed: "12345", cfg: 3.5 } }), model());
    expect(recipe).toEqual({ prompt: "a cat", negative: "blurry", size: { width: 1024, height: 1536 }, steps: 30, seed: 12345, loras: [] });
  });

  it("drops the negative for a model that takes none and a size the model refuses", () => {
    const quiet = model({ caps: { negative_prompt: false } as ModelCard["caps"] });
    expect(exampleRecipe(example({ negative: "blurry" }), quiet)?.negative).toBe("");
    expect(exampleRecipe(example({ params: { size: "1000x1000" } }), model())?.size).toBeNull();
    expect(exampleRecipe(example({ params: { size: "4096x4096" } }), model())?.size).toBeNull();
    expect(exampleRecipe(example({ params: { size: "1024x1024" } }), null)?.size).toBeNull();
  });

  it("drops steps and a seed that are not whole numbers in range", () => {
    const recipe = exampleRecipe(example({ params: { steps: 0, seed: -1 } }), model());
    expect(recipe?.steps).toBeNull();
    expect(recipe?.seed).toBeNull();
    expect(exampleRecipe(example({ params: { steps: 5000, seed: 1e16 } }), model())).toMatchObject({ steps: null, seed: null });
    expect(exampleRecipe(example({ params: { steps: "x", seed: 1.5 } }), model())).toMatchObject({ steps: null, seed: null });
  });

  it("lists the LoRAs the example names", () => {
    const recipe = exampleRecipe(example({ params: { loras: [{ name: "Detail", weight: 0.8 }, { name: null, weight: 1 }, { name: " Style " }] } }), model());
    expect(recipe?.loras).toEqual(["Detail", "Style"]);
  });

  it("gives nothing for an example without a prompt", () => {
    expect(exampleRecipe(example({ prompt: null }), model())).toBeNull();
    expect(exampleRecipe(example({ prompt: "  " }), model())).toBeNull();
  });

  it("checks a size against the model's rule", () => {
    expect(sizeAccepted({ width: 1024, height: 1024 }, rule)).toBe(true);
    expect(sizeAccepted({ width: 2048, height: 2048 }, rule)).toBe(false);
    expect(sizeAccepted({ width: 500, height: 1024 }, rule)).toBe(false);
    expect(sizeAccepted({ width: 1030, height: 1024 }, rule)).toBe(false);
  });

  it("switches to a usable set of the example's family, else keeps the chosen one", () => {
    const sets = [model({ id: "qwen", family: "qwen-image-21" }), model({ id: "krea-off", unavailable: { code: "not_installed", detail: "" } }), model({ id: "krea" })];
    expect(setFor("krea2-turbo", sets, "qwen")?.id).toBe("krea");
    expect(setFor("krea2-turbo", sets, "krea-off")?.id).toBe("krea-off");
    expect(setFor("flux3-klein", sets, "qwen")?.id).toBe("qwen");
    expect(setFor(null, sets, "qwen")?.id).toBe("qwen");
    expect(setFor("krea2-turbo", [], null)).toBeNull();
  });

  it("adds trigger words to the prompt once", () => {
    expect(withTriggers("a cat", ["ohwx", " style "])).toBe("a cat, ohwx, style");
    expect(withTriggers("a cat, OHWX", ["ohwx", "style", "style"])).toBe("a cat, OHWX, style");
    expect(withTriggers("  ", ["ohwx"])).toBe("ohwx");
  });
});

describe("failures", () => {
  it("reads the wait of a rate limit and never a negative one", () => {
    const view = failureView(new CatalogFailure("rate_limited", "Wait a little.", { host: "civitai.com", retry_after_seconds: 41.2 }));
    expect(view).toEqual({ code: "rate_limited", text: "Wait a little.", seconds: 42, keyOf: null, url: null });
    expect(failureView(new CatalogFailure("rate_limited", "x", { retry_after_seconds: -3 })).seconds).toBe(0);
  });

  it("names the source whose key a failure is about, and the page of a gated repository", () => {
    expect(failureView(new CatalogFailure("key_required", "Add a key.", { source: "civitai" })).keyOf).toBe("civitai");
    expect(failureView(new CatalogFailure("key_refused", "Bad key.", { source: "hf" })).keyOf).toBe("hf");
    expect(failureView(new CatalogFailure("gated", "Accept the terms.", { url: "https://huggingface.co/a/b" }))).toMatchObject({ keyOf: "hf", url: "https://huggingface.co/a/b" });
    expect(failureView(new CatalogFailure("not_found", "No such model.", { source: "hf" })).keyOf).toBeNull();
  });

  it("has no words of its own for a service that did not answer", () => {
    expect(failureView(new TypeError("Failed to fetch"))).toEqual({ code: null, text: null, seconds: null, keyOf: null, url: null });
    expect(failureView(new CatalogFailure("bad_response", "  ", {})).text).toBeNull();
  });

  it("marks a tab whose site keeps something behind a key", () => {
    expect(wantsKey({ needs_key_for: ["download"] })).toBe(true);
    expect(wantsKey({ needs_key_for: [] })).toBe(false);
  });
});

describe("a batch of chosen models and files", () => {
  const file = (patch: Partial<FileRef> = {}) => ({ name: "a.safetensors", bytes: 100, sha256: "aa", needs_key: false, installed: null, primary: false, ...patch }) as FileRef;
  const keyed = { key_set: true };
  const keyless = { key_set: false };

  it("takes a file without a question only when it is checked against a size and a hash and needs no missing key", () => {
    expect(fileVerdict(file(), keyless)).toBe("ready");
    expect(fileVerdict(file({ installed: "x" }), keyless)).toBe("have");
    expect(fileVerdict(file({ needs_key: true }), keyless)).toBe("key");
    expect(fileVerdict(file({ needs_key: true }), keyed)).toBe("ready");
    expect(fileVerdict(file({ sha256: null }), keyed)).toBe("unverified");
    expect(fileVerdict(file({ bytes: 0 }), keyed)).toBe("unverified");
  });

  it("downloads the main file of the newest version of a chosen model", () => {
    const versions = [
      { id: "9", installed: null, files: [file({ name: "side.yaml" }), file({ name: "main.safetensors", primary: true, bytes: 700 })] },
      { id: "8", installed: null, files: [file({ name: "old.safetensors", primary: true })] },
    ] as Version[];
    expect(pickOf(versions, keyless)).toEqual({ state: "ready", version: "9", file: "main.safetensors", bytes: 700, old: [] });
    expect(pickOf(versions, keyless, { model: false, versions: new Set(["9"]) })).toMatchObject({ state: "ready", version: "8" });
  });

  it("leaves to a person a model with no file, behind a key, or with nothing to check the download against", () => {
    expect(pickOf([], keyless)).toEqual({ state: "look", why: "nothing" });
    expect(pickOf([{ id: "9", installed: null, files: [] }] as unknown as Version[], keyless)).toEqual({ state: "look", why: "nothing" });
    expect(pickOf([{ id: "9", installed: null, files: [file({ needs_key: true })] }] as Version[], keyless)).toEqual({ state: "look", why: "key" });
    expect(pickOf([{ id: "9", installed: null, files: [file({ sha256: null })] }] as Version[], keyless)).toEqual({ state: "look", why: "unverified" });
    expect(pickOf([{ id: "9", installed: "asset", files: [file()] }] as Version[], keyless)).toEqual({ state: "have" });
  });

  it("updates an installed model inside the base of the installed file, never onto another base", () => {
    const of = (id: string, family: string, installed: string | null) => ({ id, family, base: null, installed, files: [file({ name: `${id}.safetensors`, primary: true })] });
    expect(pickOf([of("10", "flux", null), of("9", "sdxl", null), of("8", "sdxl", "asset")] as Version[], keyless)).toEqual({ state: "ready", version: "9", file: "9.safetensors", bytes: 100, old: ["asset"] });
    expect(pickOf([of("10", "flux", null), of("9", "sdxl", null), of("8", "sdxl", "asset")] as Version[], keyless, { model: false, versions: new Set(["9"]) })).toEqual({ state: "have" });
    expect(pickOf([of("9", "sdxl", null), of("8", "sdxl", "asset")] as Version[], keyless, { model: true, versions: new Set() })).toEqual({ state: "have" });
    expect(pickOf([of("10", "flux", null), of("8", "sdxl", "asset")] as Version[], keyless)).toEqual({ state: "have" });
    expect(pickOf([of("10", "flux", null), of("8", "sdxl", null)] as Version[], keyless)).toMatchObject({ state: "ready", version: "10" });
  });

  it("sums what can go to the queue against the free space", () => {
    const ready = (bytes: number): Picked => ({ state: "ready", version: "9", file: "f", bytes, old: [] });
    const picks = [{ picked: ready(300) }, { picked: ready(200) }, { picked: { state: "reading" } as Picked }, { picked: { state: "look", why: "key" } as Picked }, { picked: { state: "have" } as Picked }];
    expect(picksSum(picks, 1000)).toEqual({ count: 5, ready: 2, bytes: 500, reading: 1, held: 1, short: 0 });
    expect(picksSum(picks, 400).short).toBe(100);
    expect(picksSum(picks, null).short).toBe(0);
    expect(picksSum([], 10)).toEqual({ count: 0, ready: 0, bytes: 0, reading: 0, held: 0, short: 0 });
  });

  it("reads links one per line: the model pages once each, and the lines that are none", () => {
    expect(readLinks("https://civitai.com/models/5/name\n\n  civitai.com/models/5  \nhttps://huggingface.co/owner/name\njust words\nhttps://example.com/x")).toEqual({
      found: [{ source: "civitai", id: "5" }, { source: "hf", id: "owner/name" }],
      bad: ["just words", "https://example.com/x"],
    });
    expect(readLinks("  \n")).toEqual({ found: [], bad: [] });
  });
});

describe("the pictures a tile walks through", () => {
  const media = (url: string, kind: "image" | "video" = "image") => ({ url, width: 1, height: 1, kind, preview_url: null, adult_level: 0 });

  it("are the pictures of the newest version, each once, without videos", () => {
    const versions = [{ examples: [{ media: media("a") }, { media: media("v", "video") }, { media: media("a") }, { media: media("b") }] }, { examples: [{ media: media("old") }] }] as Version[];
    expect(hoverPictures(versions).map((one) => one.url)).toEqual(["a", "b"]);
    expect(hoverPictures([])).toEqual([]);
  });

  it("are a few, however many examples a version has", () => {
    const many = [{ examples: Array.from({ length: 30 }, (_, at) => ({ media: media(`p${at}`) })) }] as Version[];
    expect(hoverPictures(many)).toHaveLength(HOVER_PICTURES);
  });
});

describe("filters kept under a name", () => {
  const filters = { text: "cat", kind: "lora" as const, families: ["krea2-turbo"], sort: "newest" as const, period: "week" as const };
  const hide = { installed: true, early: false, paid: false, banned: true };

  it("keep the filters and what is hidden, without the search word", () => {
    expect(presetOf("  Fresh LoRAs ", filters, hide)).toEqual({ name: "Fresh LoRAs", kind: "lora", families: ["krea2-turbo"], sort: "newest", period: "week", hide });
  });

  it("replace a preset of the same name and add another", () => {
    const first = presetOf("One", filters, hide);
    const again = presetOf("one", { ...filters, kind: null }, hide);
    expect(withPreset([first], again)).toEqual([again]);
    expect(withPreset([first], presetOf("Two", filters, hide)).map((one) => one.name)).toEqual(["One", "Two"]);
  });

  it("come back as they were kept, and what is not a preset is left out", () => {
    const kept = JSON.parse(JSON.stringify({ civitai: [presetOf("One", filters, hide), { name: "", kind: "lora" }, "text", { name: "Bad", kind: "weird", families: [], sort: "newest", period: "week" }], hf: "none" })) as unknown;
    expect(keptPresets(kept)).toEqual({ civitai: [presetOf("One", filters, hide)], hf: [] });
    expect(keptPresets(null)).toEqual({});
    expect(keptPresets("text")).toEqual({});
  });

  it("fit a site only while it still has their order", () => {
    const preset = presetOf("One", filters, hide);
    expect(keptFilters(preset, civitai, ["krea2-turbo", "flux"])).toEqual({ ...filters, text: "" });
    expect(keptFilters({ ...preset, sort: "relevance" }, civitai, ["krea2-turbo"])).toBeNull();
  });

  it("offer the bases a person did not hide", () => {
    const families = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
    expect(offeredFamilies(families, ["b", "gone"])).toEqual([{ id: "a", name: "A" }]);
    expect(offeredFamilies(families, [])).toEqual(families);
  });
});

describe("several installed files at once", () => {
  const order = ["a", "b", "c", "d"];

  it("tick and untick one tile", () => {
    expect(toggled([], order, "b", null, false)).toEqual(["b"]);
    expect(toggled(["b", "c"], order, "b", "c", false)).toEqual(["c"]);
  });

  it("take every tile from the last ticked one with Shift, in either direction", () => {
    expect(toggled(["a"], order, "c", "a", true)).toEqual(["a", "b", "c"]);
    expect(toggled(["d"], order, "b", "d", true)).toEqual(["d", "b", "c"]);
    expect(toggled([], order, "c", null, true)).toEqual(["c"]);
    expect(toggled(["a"], order, "c", "gone", true)).toEqual(["a", "c"]);
  });

  it("take the tiles a frame drawn with the mouse touches", () => {
    const at = (frame: { left: number; top: number; right: number; bottom: number }) => tilesInFrame(7, 3, 320, 150, 10, frame);
    expect(at({ left: 0, top: 0, right: 50, bottom: 50 })).toEqual([0]);
    expect(at({ left: 105, top: 155, right: 108, bottom: 158 })).toEqual([]);
    expect(at({ left: 250, top: 200, right: 90, bottom: 100 })).toEqual([0, 1, 2, 3, 4, 5]);
    expect(at({ left: 0, top: 330, right: 320, bottom: 400 })).toEqual([6]);
  });

  it("write the call of a LoRA by its file's name", () => {
    expect(loraSyntax({ file: "models/lora/krea2-turbo/Ink Wash.v2.safetensors" })).toBe("<lora:Ink Wash.v2:1>");
    expect(loraSyntax({ file: "plain" })).toBe("<lora:plain:1>");
  });
});
