import { describe, expect, it, vi } from "vitest";
import { documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { createCanvasStore } from "../src/components/canvas/canvasStore";
import type { CanvasNode, Descriptor, LayerTag, StoredDocument } from "../src/components/canvas/canvasTypes";

const style = { name: "Same name", visible: true, opacity: 1, op: "svg:src-over" };
const raster = (hash: string, x: number, y: number): CanvasNode =>
  ({ ...style, kind: "layer", x, y, png: { hash } });
const tag = (id: string): LayerTag => ({ id, kind: "raster", locked: false });
const savedDigest = "a".repeat(64);
const savedPixels = new Blob(["saved raster"], { type: "image/png" });

function nested(children: CanvasNode[], tags: LayerTag[]): Descriptor {
  return {
    width: 32, height: 32, work_ids: [], merged: { hash: "merged" },
    stack: [{ ...style, kind: "stack", isolated: false, children }],
    edit_metadata: { art_studio_canvas: { version: 1, layers: [
      { id: "group", kind: "group", locked: false, children: tags },
    ] } },
  };
}

const savedRasters = [raster(savedDigest, -4, 9), raster("other", 2, 2)];
const saved = nested(savedRasters, [tag("target"), tag("other")]);
const current = nested([raster("other", 2, 2), raster("new", 13, 17)], [tag("other"), tag("target")]);

async function fixture(historical = saved, live = current) {
  const view = (active = "live"): StoredDocument => ({
    pid: "p", id: "d", head: "live", revision: 2, active, points: [],
    steps: [
      { id: "saved", parent: null, reason: "open", timestamp: 1 },
      { id: "live", parent: "saved", reason: "edit", timestamp: 2 },
    ],
    document: active === "saved" ? historical : live,
  });
  const port = {
    ...documentApi,
    discover: vi.fn(async () => new Set(documentTools)),
    get: vi.fn<typeof documentApi.get>(async (_pid, _id, step) => view(step)),
    media: vi.fn<typeof documentApi.media>(async () => savedPixels),
    checkout: vi.fn<typeof documentApi.checkout>(),
    save: vi.fn<typeof documentApi.save>(),
  };
  const store = createCanvasStore(port);
  await store.getState().openProject("p", "d");
  expect(store.getState().openProblem).toBeNull();
  const key = JSON.stringify(["p", "d"]);
  const tab = store.getState().tabs[key];
  port.get.mockClear();
  const read = (id = "target", step = "saved") => store.getState().readRestoreSource(key, tab.incarnation, step, id);
  return { store, tab, port, read, view };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

describe("read identified canvas restore source", () => {
  it("reads the saved pixels and offset of a moved, reordered nested raster without checkout or save", async () => {
    const { store, tab, port, read } = await fixture();
    const result = await read();
    expect(result).toEqual({ png: savedPixels, x: -4, y: 9, hash: savedDigest, step: "saved" });
    expect(result.png).toBe(savedPixels);
    expect(port.get).toHaveBeenCalledExactlyOnceWith("p", "d", "saved");
    expect(port.media).toHaveBeenCalledExactlyOnceWith("p", "d", savedDigest);
    expect(port.checkout).not.toHaveBeenCalled();
    expect(port.save).not.toHaveBeenCalled();
    expect(store.getState().tabs[tab.key]).toBe(tab);
  });

  it.each([
    ["missing", nested(savedRasters, [tag("different"), tag("other")]), "canvas_invalid_layer"],
    ["untagged", { ...saved, edit_metadata: null }, "canvas_invalid_metadata"],
    ["ambiguous", nested(savedRasters, [tag("target"), tag("target")]), "canvas_invalid_metadata"],
    ["unsupported", nested(savedRasters, [{ ...tag("target"), kind: "mask" }, tag("other")]), "canvas_invalid_layer"],
  ] as const)("rejects a %s historical identity before fetching media", async (_label, historical, code) => {
    const { port, read } = await fixture(historical);
    await expect(read()).rejects.toMatchObject({ code });
    expect(port.get).toHaveBeenCalledExactlyOnceWith("p", "d", "saved");
    expect(port.media).not.toHaveBeenCalled();
  });

  it("rejects a synthetic live ID, a missing destination, and an unavailable step before reads", async () => {
    const legacy = await fixture(saved, { ...current, edit_metadata: null });
    await expect(legacy.read("layer.0.1")).rejects.toMatchObject({ code: "canvas_invalid_metadata" });
    expect(legacy.port.get).not.toHaveBeenCalled();
    expect(legacy.port.media).not.toHaveBeenCalled();

    const { port, read } = await fixture();
    await expect(read("absent")).rejects.toMatchObject({ code: "canvas_invalid_layer" });
    await expect(read("target", "absent")).rejects.toMatchObject({ code: "canvas_stale_action" });
    expect(port.get).not.toHaveBeenCalled();
    expect(port.media).not.toHaveBeenCalled();
  });

  it("does not request media if the head changes during the historical GET", async () => {
    const { store, tab, port, read, view } = await fixture();
    const response = deferred<StoredDocument>();
    port.get.mockReturnValueOnce(response.promise);
    const pending = read();
    store.setState({ tabs: { [tab.key]: { ...tab, head: "other-head" } } });
    response.resolve(view("saved"));
    await expect(pending).rejects.toMatchObject({ code: "canvas_stale_action" });
    expect(port.get).toHaveBeenCalledExactlyOnceWith("p", "d", "saved");
    expect(port.media).not.toHaveBeenCalled();
  });

  it.each([
    ["descriptor", "sibling edit"],
    ["descriptor", "retained step removal"],
    ["media", "sibling edit"],
    ["media", "retained step removal"],
  ] as const)("rejects a %s read after a %s without replacing the destination", async (phase, change) => {
    const { store, tab, port, read, view } = await fixture();
    const descriptor = deferred<StoredDocument>();
    const media = deferred<Blob>();
    const requested = deferred<void>();
    port.get.mockReturnValueOnce(descriptor.promise);
    port.media.mockImplementationOnce(() => {
      requested.resolve(undefined);
      return media.promise;
    });
    const pending = read();
    if (phase === "media") {
      descriptor.resolve(view("saved"));
      await requested.promise;
    }

    if (change === "sibling edit") {
      store.setState({ tabs: { [tab.key]: { ...tab, problem: { code: "project_changed", detail: "" } } } });
      store.getState().patchLayer(tab.key, "other", { name: "Renamed sibling" });
    } else {
      const steps = tab.history.steps.filter((step) => step.id !== "saved");
      store.setState({ tabs: { [tab.key]: { ...tab, history: { ...tab.history, steps } } } });
    }
    const live = store.getState().tabs[tab.key];
    expect(live.layers.find((layer) => layer.id === "target")?.node).toBe(tab.layers.find((layer) => layer.id === "target")?.node);
    expect(live.doc.width).toBe(tab.doc.width);
    expect(live.doc.height).toBe(tab.doc.height);
    expect(live.head).toBe(tab.head);
    expect(live.revision).toBe(tab.revision);

    if (phase === "descriptor") descriptor.resolve(view("saved"));
    media.resolve(savedPixels);
    await expect(pending).rejects.toMatchObject({ code: "canvas_stale_action" });
    expect(port.media).toHaveBeenCalledTimes(phase === "descriptor" ? 0 : 1);
    expect(port.checkout).not.toHaveBeenCalled();
    expect(port.save).not.toHaveBeenCalled();
    expect(store.getState().tabs[tab.key]).toBe(live);
  });

  it.each([
    { label: "tab is replaced", change: { incarnation: "different" } },
    { label: "revision changes", change: { revision: 3 } },
    { label: "destination is removed", change: { layers: [] } },
  ])("does not return media if the $label during the media read", async ({ change }) => {
    const { store, tab, port, read } = await fixture();
    const response = deferred<Blob>();
    const requested = deferred<void>();
    port.media.mockImplementationOnce(() => {
      requested.resolve(undefined);
      return response.promise;
    });
    const pending = read();
    await requested.promise;
    store.setState({ tabs: { [tab.key]: { ...tab, ...change } } });
    response.resolve(savedPixels);
    await expect(pending).rejects.toMatchObject({ code: "canvas_stale_action" });
    expect(port.get).toHaveBeenCalledExactlyOnceWith("p", "d", "saved");
    expect(port.media).toHaveBeenCalledExactlyOnceWith("p", "d", savedDigest);
  });
});
