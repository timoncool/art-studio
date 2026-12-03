import { expect, it, vi } from "vitest";
import { documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { createCanvasStore, useCanvas } from "../src/components/canvas/canvasStore";
import type { CanvasNode, Descriptor, EditorMetadata, HistoryStep } from "../src/components/canvas/canvasTypes";
import { checkoutHistory, historyRows } from "../src/components/canvas/historyRows";

it("restores the grouped branch and its recovery snapshot without choosing an ambiguous Redo", async () => {
  const pid = "project";
  const id = "grouped-history";
  const style = { visible: true, opacity: 1, op: "svg:src-over" };
  const ink: CanvasNode = { ...style, kind: "layer", name: "Ink", x: 0, y: 0, png: { hash: "ink" } };
  const paper: CanvasNode = { ...style, kind: "layer", name: "Paper", x: 0, y: 0, png: { hash: "paper" } };
  const tags: EditorMetadata = { version: 1, layers: [
    { id: "ink", kind: "raster", locked: false }, { id: "paper", kind: "raster", locked: false },
  ] };
  const original: Descriptor = {
    width: 2, height: 1, merged: { hash: "merged" }, work_ids: [], stack: [ink, paper],
    edit_metadata: { art_studio_canvas: tags },
  };
  const grouped: Descriptor = {
    ...original,
    stack: [{ ...style, kind: "stack", name: "Artwork", isolated: false, children: [ink, paper] }],
    edit_metadata: { art_studio_canvas: { ...tags, layers: [
      { id: "artwork", kind: "group", locked: false, children: tags.layers },
    ] } },
  };
  const competing: Descriptor = { ...original, stack: [{ ...ink, name: "Renamed ink" }, paper] };
  const steps: HistoryStep[] = [
    { id: "original", parent: null, timestamp: 1, reason: "open" },
    { id: "grouped", parent: "original", timestamp: 2, reason: "edit" },
    { id: "competing", parent: "original", timestamp: 3, reason: "edit" },
  ];
  const recovery: HistoryStep = { id: "recovered-group", parent: "grouped", timestamp: 4, reason: "recovery" };
  const snapshots = new Map([
    ["original", original], ["grouped", grouped], ["competing", competing], [recovery.id, grouped],
  ]);
  let head = "competing";
  let revision = 4;
  const port = {
    ...documentApi,
    discover: vi.fn(async () => new Set(documentTools)),
    get: vi.fn<typeof documentApi.get>(async (pid, id, active = head) => {
      const document = snapshots.get(active);
      if (!document) throw new Error(`Missing snapshot: ${active}`);
      return { pid, id, head, active, revision, document, steps, points: [recovery] };
    }),
    checkout: vi.fn<typeof documentApi.checkout>(async (pid, id, step, expected) => {
      expect(expected).toBe(revision);
      expect(snapshots.has(step)).toBe(true);
      head = step;
      return { pid, id, head, revision: ++revision };
    }),
  };
  const store = createCanvasStore(port);
  await store.getState().openProject(pid, id);
  const key = store.getState().active!;
  const tab = () => store.getState().tabs[key];
  const checkout = vi.spyOn(store.getState(), "checkout");
  const previous = useCanvas.getState();
  useCanvas.setState(store.getState(), true);
  const stop = store.subscribe((next) => useCanvas.setState(next, true));
  const select = async (target: Parameters<typeof checkoutHistory>[1]) => {
    expect(checkoutHistory(tab(), target)).toBe(true);
    await checkout.mock.results.at(-1)!.value;
  };
  try {
    expect(tab().descriptor).toEqual(competing);
    await select({ direction: "undo" });
    expect(tab().head).toBe("original");
    expect(tab().descriptor).toEqual(original);
    expect(historyRows(tab()).children.map(({ id }) => id)).toEqual(["competing", "grouped"]);
    expect(checkoutHistory(tab(), { direction: "redo" })).toBe(false);
    expect(checkout).toHaveBeenCalledTimes(1);

    await select({ step: "grouped" });
    expect(tab().head).toBe("grouped");
    expect(tab().descriptor).toEqual(grouped);
    expect(historyRows(tab()).steps.map(({ step, state }) => [step.id, state])).toEqual([
      ["competing", "undone"], ["grouped", "current"], ["original", "ancestor"],
    ]);
    expect(checkoutHistory(tab(), { direction: "redo" })).toBe(false);

    await select({ step: "competing" });
    expect(tab().descriptor).toEqual(competing);
    const { points } = historyRows(tab());
    expect(points).toEqual([recovery]);
    await select({ step: points[0].id });
    expect(tab().head).toBe(recovery.id);
    expect(tab().descriptor).toEqual(grouped);
    expect(tab().layers.map(({ id, kind, depth }) => [id, kind, depth])).toEqual([
      ["artwork", "group", 0], ["ink", "raster", 1], ["paper", "raster", 1],
    ]);
    expect(port.get).toHaveBeenLastCalledWith(pid, id, recovery.id);
    expect(port.checkout.mock.calls).toEqual([
      [pid, id, "original", 4], [pid, id, "grouped", 5], [pid, id, "competing", 6], [pid, id, recovery.id, 7],
    ]);
  } finally {
    stop();
    useCanvas.setState(previous, true);
    checkout.mockRestore();
  }
});
