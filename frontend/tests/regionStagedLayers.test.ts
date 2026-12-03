import { afterEach, expect, it, vi } from "vitest";
import { regionApi, type RegionRun } from "../src/components/canvas/region/regionApi";
import {
  DEFAULT_AREA, fullBounds, insertResult, rememberRun, stageJob, useRegion, type RegionHost,
} from "../src/components/canvas/region/regionState";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useRegion.setState({ documents: {} });
});

it("keeps a staged result pending after its source revision changes", async () => {
  const stamp = { incarnation: "original", generation: 0, width: 3, height: 2 };
  const size = { width: stamp.width, height: stamp.height };
  let liveStamp = stamp;
  const png = new Blob(["image"], { type: "image/png" });
  const run: RegionRun = {
    kind: "region", source_work: "source", pid: "project", operation: "edit", size,
    bounds: fullBounds(size), mask: png, area: DEFAULT_AREA, options: { model: "mock", prompt: "edit", strength: 0.5 },
    compositeStamp: stamp,
  };
  vi.spyOn(regionApi, "watch").mockResolvedValue({ work: "result", work_id: "result", status: "accepted", attempts: [] });
  const ticket = { jobs: ["job"], task: null };
  const pending = { run: rememberRun(run), ticket, remaining: ticket.jobs, sourceStamp: stamp };
  useRegion.getState().patch("doc", { waiting: pending });
  await stageJob("doc", pending, new AbortController().signal);
  const state = () => useRegion.getState().documents.doc;
  const [item] = state().staged;
  expect(item.sourceStamp).toEqual(stamp);
  expect(state().waiting).toBeNull();

  const work = vi.spyOn(regionApi, "work").mockResolvedValue({
    ...size, id: "result", parent: { work: "source" }, recipe: { source_input: "composite" },
  } as Awaited<ReturnType<typeof regionApi.work>>);
  const file = vi.spyOn(regionApi, "file").mockResolvedValue(png);
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ ...size, close: vi.fn() })));
  const inserted: RegionHost["doc"]["layers"][number] = {
    id: "group", kind: "group", x: 0, y: 0, opacity: 1, visible: true, locked: false, name: "Result",
    meta: { regionWork: "result" },
  };
  const acceptComposite = vi.fn(async () => {
    host.doc = { ...host.doc, layers: [inserted] };
    return inserted.id;
  });
  const host: RegionHost = {
    doc: { ...size, pid: run.pid, id: "doc", name: "Source", sourceWork: run.source_work, frame: null, layers: [] },
    viewport: document.createElement("div"), selection: null, tool: "rect", activeLayerId: null, temporaryPan: false,
    readCompositeStamp: () => liveStamp, acceptComposite, addLayer: vi.fn(), layerPixels: vi.fn(), setTool: vi.fn(),
    setSelection: vi.fn(), toDocument: vi.fn(), toViewport: vi.fn(), undoLastEdit: vi.fn(), setBusy: vi.fn(), setFrame: vi.fn(),
  };
  const accept = (signal = new AbortController().signal) => insertResult(host, item, "Result", false, signal, () => host);
  for (const changed of [{ ...stamp, generation: 1 }, { ...stamp, incarnation: "reopened" }]) {
    liveStamp = changed;
    await expect(accept()).rejects.toMatchObject({ code: "source_changed" });
  }
  await expect(accept(AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  expect(work).not.toHaveBeenCalled();
  expect(file).not.toHaveBeenCalled();

  liveStamp = stamp;
  file.mockImplementationOnce(async () => {
    liveStamp = { ...stamp, generation: 1 };
    return png;
  });
  await expect(accept()).rejects.toMatchObject({ code: "source_changed" });
  liveStamp = stamp;
  file.mockRejectedValueOnce(new Error("read failed"));
  await expect(accept()).rejects.toThrow("read failed");
  expect(state().staged).toEqual([item]);
  expect(host.doc.layers).toHaveLength(0);
  expect(acceptComposite).not.toHaveBeenCalled();
  expect(host.addLayer).not.toHaveBeenCalled();

  await expect(accept()).resolves.toBe(inserted.id);
  await expect(accept()).rejects.toMatchObject({ code: "result_invalid" });
  expect(acceptComposite).toHaveBeenCalledTimes(1);
  expect(host.doc.layers).toEqual([inserted]);
});
