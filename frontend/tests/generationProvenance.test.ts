import { createHash, webcrypto } from "node:crypto";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CanvasWorkspace from "../src/components/canvas/CanvasWorkspace";
import { canvasError, documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { useCanvas } from "../src/components/canvas/canvasStore";
import type { CanvasAddonProps, CanvasNode, HashRef, MediaRef, StoredDocument } from "../src/components/canvas/canvasTypes";
import { regionApi, type ReviewWork } from "../src/components/canvas/region/regionApi";
import {
  DEFAULT_AREA, captureRegionSource, insertResult, prepareRun, rememberRun, stageJob, useRegion,
} from "../src/components/canvas/region/regionState";
import { art } from "../src/lib/art";

const addon = vi.hoisted(() => ({ host: null as CanvasAddonProps["host"] | null }));
vi.mock("../src/components/canvas/region/RegionTools", () => ({
  default: ({ host }: CanvasAddonProps) => { addon.host = host; return null; },
}));

const size = { width: 3, height: 2 };
const extended = { width: 4, height: 2 };
const png = (tag: string, geometry = size) => new Blob([JSON.stringify({ ...geometry, tag })], { type: "image/png" });
const pixels = png("composite");
const storedLayer = png("stored layer");
const changedLayer = png("updated layer");
const digest = async (blob: Blob) => createHash("sha256").update(new Uint8Array(await blob.arrayBuffer())).digest("hex");
const key = JSON.stringify(["project", "doc"]);
const stageKey = JSON.stringify(["project", "doc", "source"]);
const host = () => {
  if (!addon.host) throw new Error("Canvas did not mount the region addon");
  return addon.host;
};
const signal = () => new AbortController().signal;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const initialCanvas = useCanvas.getState();
const initialRegion = useRegion.getState();
let dispose: (() => Promise<void>) | undefined;

beforeEach(() => {
  const masks = new WeakSet<HTMLCanvasElement>();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("createImageBitmap", async (blob: Blob) => ({ ...JSON.parse(await blob.text()), close() {} }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return {
      canvas: this, fillRect() {}, setTransform() {}, resetTransform() {}, clearRect() {}, drawImage() {},
      save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
      putImageData: () => { masks.add(this); },
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, reply) {
    const geometry = { width: this.width, height: this.height };
    reply(masks.has(this) ? png("mask", geometry) : geometry.width === size.width && geometry.height === size.height
      ? pixels : png("rendered", geometry));
  });
});

afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  addon.host = null;
  useCanvas.setState(initialCanvas, true);
  useRegion.setState(initialRegion, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function editor() {
  const hash = await digest(storedLayer);
  const media = new Map([[hash, storedLayer]]);
  const source: CanvasNode = {
    kind: "layer", name: "Source", visible: true, opacity: 0.6, op: "svg:multiply", x: 1, y: -1, png: { hash },
  };
  let stored: StoredDocument = {
    pid: "project", id: "doc", head: "root", active: "root", revision: 1, steps: [], points: [],
    document: {
      ...size, merged: { hash }, work_ids: ["source"], stack: [
        { kind: "stack", name: "Group", opacity: 0.8, visible: true, op: "svg:src-over", isolated: true,
          children: [source, { ...source, name: "Hidden", visible: false }] },
      ],
    },
  };
  vi.spyOn(documentApi, "get").mockImplementation(async () => structuredClone(stored));
  vi.spyOn(documentApi, "media").mockImplementation(async (_pid, _id, id) => {
    const blob = media.get(id);
    if (!blob) throw new Error(`Unknown media ${id}`);
    return blob;
  });
  vi.spyOn(documentApi, "upload").mockImplementation(async (blob) => {
    const hash = await digest(blob);
    media.set(hash, blob);
    return { input_id: hash };
  });
  const toHash = (ref: MediaRef): HashRef => "hash" in ref ? ref : { hash: ref.input_id };
  const tree = (nodes: CanvasNode<MediaRef>[]): CanvasNode[] => nodes.map((node) => node.kind === "stack"
    ? { ...node, children: tree(node.children) } : { ...node, png: toHash(node.png) });
  const save = vi.spyOn(documentApi, "save").mockImplementation(async (_pid, _id, body) => {
    expect(body.baseStep).toBe(stored.head);
    const revision = stored.revision + 1;
    const head = `head-${revision}`;
    const step = { id: head, parent: stored.head, reason: body.reason, timestamp: revision };
    const document = { ...body.document, stack: tree(body.document.stack), merged: toHash(body.document.merged) };
    stored = structuredClone({ ...stored, head, revision, active: head, steps: [step, ...stored.steps], document });
    return { pid: stored.pid, id: stored.id, head, revision };
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  dispose = async () => { await act(async () => root.unmount()); container.remove(); };
  await act(async () => {
    useCanvas.setState({ tools: new Set(documentTools) });
    await useCanvas.getState().openProject("project", "doc");
    root.render(createElement(CanvasWorkspace));
  });
  return { save, read: () => stored, hash };
}

function region(kind: "region" | "extend") {
  const frame = kind === "extend" ? { ...extended, x: -1, y: 0 } : null;
  const options = { model: "fixture", prompt: "submitted prompt", strength: 0.6 };
  const seed = 827;
  const origin = {
    engine: "fixture", engine_version: "1", model: options.model, family: "fixture", place: "local", seed, settings: {},
  };
  const extendSource = { input: "source-upload", of: "source", preserve_alpha: true };
  const recipe: ReviewWork["recipe"] = kind === "extend"
    ? { model: options.model, operation: "extend", source: extendSource, prompt: "validated prompt", steps: 12, seed: 0 }
    : { model: options.model, operation: "fill", source_input: "source-upload", mask_input: "mask-upload",
      options: { ...options, steps: 16, seed: 0 }, area: DEFAULT_AREA };
  const work: ReviewWork = {
    id: "result", parent: { work: "source", relation: kind }, project: "project", origin, recipe,
    created_at: 0, file: "result.png", prompt: options.prompt, favorite: false, disliked: false,
    timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
    ...(kind === "extend" ? { ...extended, operation: "extend", task: "task" } : { ...size, operation: "fill" }),
  };
  const getWork = vi.spyOn(regionApi, "work").mockImplementation(async (id) => (
    id === "source" ? { ...work, ...size, id, file: "source.png", recipe: { model: options.model } } : work
  ));
  const upload = vi.spyOn(art, "addInput").mockImplementation(async (blob) => (
    { ...size, id: blob === pixels ? "source-upload" : "mask-upload" }
  ));
  const create = vi.spyOn(art, "create").mockResolvedValue({ id: "task", recipe: { model: options.model }, units: [{ index: 0, job_id: "job", seed }] });
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({ job_id: "job" }));
  vi.stubGlobal("fetch", fetch);
  vi.spyOn(regionApi, "watch").mockResolvedValue({ work: "result", work_id: "result", status: "accepted", attempts: [] });
  const result = png("generated", kind === "extend" ? extended : size);
  const file = vi.spyOn(regionApi, "file").mockResolvedValue(result);
  const prepare = () => prepareRun(host(), "fill", options, DEFAULT_AREA, frame, true, signal());
  const stage = async () => {
    const run = await prepare();
    const ticket = await regionApi.launch(run, signal());
    await stageJob(stageKey, { ticket, run: rememberRun(run), remaining: ticket.jobs }, signal());
    const [staged] = useRegion.getState().documents[stageKey].staged;
    return { run, ticket, staged };
  };
  return { work, seed, getWork, upload, fetch, create, file, result, prepare, stage };
}

describe("accepted composite region provenance", () => {
  it.each(["region", "extend"] as const)("reopens one %s pin with its source head, actual uploads and effective seed", async (kind) => {
    const { save, read } = await editor();
    const service = region(kind);
    const [, source] = host().doc.layers;
    await act(async () => {
      useCanvas.getState().patchLayer(key, source.id, { png: changedLayer });
      await useCanvas.getState().flush(key);
    });
    const { staged, ticket, run } = await service.stage();
    const oldHead = read().head;
    const sourceHead = run.sourceHead;
    expect(sourceHead).toEqual({
      pid: "project", docId: "doc", head: oldHead, ...size, compositeSha256: await digest(pixels),
      layerIds: ["layer.0", source.id], layers: [
        { id: "layer.0", kind: "group", depth: 0, visible: true, opacity: 0.8, op: "svg:src-over", isolated: true },
        { id: source.id, kind: "raster", depth: 1, visible: true, opacity: 0.6, op: "svg:multiply", x: 1, y: -1,
          mediaSha256: await digest(changedLayer) },
      ],
    });
    expect(Object.isFrozen(sourceHead?.layers[1])).toBe(true);
    expect(ticket.receipt?.source).toEqual({ id: "source-upload", sha256: await digest(pixels) });
    if (kind === "region" && run.kind === "region") {
      expect(ticket.receipt).toMatchObject({ submitted: JSON.parse(String(service.fetch.mock.calls[0][1].body)),
        mask: { id: "mask-upload", sha256: await digest(run.mask) } });
      run.options.prompt = "changed draft";
    } else {
      expect(ticket.receipt).toMatchObject({ submitted: { ...service.create.mock.calls[0][0], project: "project" } });
    }

    let id: string | undefined;
    const before = save.mock.calls.length;
    const incarnation = useCanvas.getState().tabs[key].incarnation;
    await act(async () => {
      host().setTool("pan");
      id = await insertResult(host(), staged, "Accepted result", true, signal(), host);
      expect(await useCanvas.getState().flush(key)).toBe(true);
      await useCanvas.getState().close(key);
      expect(useCanvas.getState().tabs[key]).toBeUndefined();
      expect(useCanvas.getState().order).not.toContain(key);
      await useCanvas.getState().openProject("project", "doc");
    });
    expect(save).toHaveBeenCalledTimes(before + 1);
    expect(read().steps[0].parent).toBe(oldHead);
    expect(useCanvas.getState().active).toBe(key);
    expect(useCanvas.getState().tabs[key].incarnation).not.toBe(incarnation);
    const [pin] = host().doc.layers;
    expect(pin).toMatchObject({ id, visible: false });
    expect(pin.meta.generatedSource).toEqual({
      version: 1, workId: "result", recipe: { ...service.work.recipe, seed: service.seed }, sourceHeads: [sourceHead],
      mediaIds: { source: ticket.receipt?.source, ...(ticket.receipt?.kind === "region" ? { mask: ticket.receipt.mask } : {}) },
    });
    expect(host().doc.layers.find((layer) => layer.id === source.id)?.meta).not.toHaveProperty("generatedSource");
  });

  it("rejects capture when flushing the source edit fails, without uploading or attaching", async () => {
    const { save, read } = await editor();
    const service = region("extend");
    save.mockRejectedValueOnce(canvasError("project_changed"));
    await act(async () => {
      useCanvas.getState().patchLayer(key, host().doc.layers[1].id, { opacity: 0.25 });
      await expect(service.prepare()).rejects.toMatchObject({ code: "canvas_unsaved" });
    });
    expect(service.upload).not.toHaveBeenCalled();
    expect(read().head).toBe("root");
    expect(host().doc.layers).toHaveLength(3);
  });

  it("rejects a generation change during upload before submitting the job", async () => {
    const { save } = await editor();
    const service = region("extend");
    const run = await service.prepare();
    const uploaded = deferred<{ id: string; width: number; height: number }>();
    service.upload.mockReturnValueOnce(uploaded.promise);
    const launched = expect(regionApi.launch(run, signal())).rejects.toMatchObject({ code: "canvas_stale_action" });
    await vi.waitFor(() => expect(service.upload).toHaveBeenCalledTimes(1));
    await act(async () => {
      useCanvas.getState().patchLayer(key, host().doc.layers[1].id, { opacity: 0.25 });
      await useCanvas.getState().flush(key);
    });
    uploaded.resolve({ ...size, id: "source-upload" });
    await launched;
    expect(service.create).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
    expect(host().doc.layers).toHaveLength(3);
  });

  it("refuses wrong work, wrong document and an accept delayed across a new generation", async () => {
    const { save, read } = await editor();
    const service = region("region");
    const { staged } = await service.stage();
    const original = host();
    const other = { ...original, doc: { ...original.doc, id: "other-doc" } };
    await expect(insertResult(other, staged, "Result", false, signal(), () => other)).rejects.toMatchObject({ code: "source_changed" });
    service.getWork.mockResolvedValueOnce({ ...service.work, recipe: { ...service.work.recipe, model: "other" } });
    await expect(insertResult(original, staged, "Result", false, signal(), host)).rejects.toMatchObject({ code: "result_invalid" });
    expect(read().head).toBe("root");
    expect(save).not.toHaveBeenCalled();

    const download = deferred<Blob>();
    service.file.mockReturnValueOnce(download.promise);
    const accept = expect(insertResult(original, staged, "Result", false, signal(), host)).rejects.toMatchObject({ code: "source_changed" });
    await vi.waitFor(() => expect(service.file).toHaveBeenCalledTimes(1));
    await act(async () => {
      useCanvas.getState().patchLayer(key, original.doc.layers[1].id, { opacity: 0.25 });
      await useCanvas.getState().flush(key);
    });
    download.resolve(service.result);
    await accept;
    expect(save).toHaveBeenCalledTimes(1);
    expect(host().doc.layers).toHaveLength(3);
  });

  it("checks generation again after a pending capture flush", async () => {
    const { save } = await editor();
    region("region");
    const barrier = deferred<void>();
    const commit = save.getMockImplementation()!;
    save.mockImplementationOnce(async (...args) => { await barrier.promise; return commit(...args); });
    await act(async () => {
      useCanvas.getState().patchLayer(key, host().doc.layers[1].id, { opacity: 0.25 });
      const capture = expect(captureRegionSource(host(), signal())).rejects.toMatchObject({ code: "canvas_stale_action" });
      await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
      useCanvas.getState().patchLayer(key, host().doc.layers[1].id, { opacity: 0.5 });
      barrier.resolve();
      await capture;
    });
    expect(host().doc.layers).toHaveLength(3);
  });
});
