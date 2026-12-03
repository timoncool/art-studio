import { describe, expect, it, vi } from "vitest";
import { canvasError, documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { canMoveLayer, createCanvasStore, type LayerInsertion } from "../src/components/canvas/canvasStore";
import type { CanvasNode, Descriptor, EditorMetadata, StoredDocument } from "../src/components/canvas/canvasTypes";

const raster = (id: string): CanvasNode => ({
  kind: "layer", name: id, x: 0, y: 0, visible: true, opacity: 1, op: "svg:src-over", png: { hash: id },
});
const tag = (id: string, locked = false) => ({ id, kind: "raster" as const, locked });
const group: CanvasNode = {
  kind: "stack", name: "group", visible: true, opacity: 1, isolated: false, op: "svg:src-over",
  children: [raster("child"), raster("sibling")],
};

async function fixture() {
  const metadata: EditorMetadata = {
    version: 1,
    layers: [
      tag("a"), tag("b"), tag("c"), tag("d"), tag("locked", true),
      { id: "filter", kind: "filter", locked: false, meta: { parentId: "group" } },
      { id: "group", kind: "group", locked: true, children: [tag("child"), tag("sibling")] },
    ],
  };
  const initial: Descriptor = {
    width: 32, height: 32, merged: { hash: "merged" }, work_ids: [],
    stack: [...["a", "b", "c", "d", "locked", "filter"].map(raster), group],
    edit_metadata: { art_studio_canvas: metadata },
  };
  const versions = new Map([["root", initial]]);
  const steps: StoredDocument["steps"] = [{ id: "root", parent: null, timestamp: 1, reason: "open" }];
  let head = "root";
  let revision = 1;
  const port: typeof documentApi = {
    ...documentApi,
    discover: vi.fn(async () => new Set(documentTools)),
    get: vi.fn(async (_pid, _id, active = head) => ({
      pid: "p", id: "d", head, revision, active, steps: [...steps], points: [], document: versions.get(active)!,
    })),
    save: vi.fn(async (_pid, _id, body, expectedRevision) => {
      if (expectedRevision !== revision) throw canvasError("project_changed");
      if (body.baseStep !== head) throw canvasError("document_superseded");
      const id = `step-${++revision}`;
      // All raster inputs in this fixture use preexisting hashes.
      versions.set(id, { ...body.document, stack: body.document.stack as Descriptor["stack"], merged: { hash: "merged" } });
      steps.push({ id, parent: head, timestamp: revision, reason: body.reason });
      head = id;
      return { pid: "p", id: "d", head, revision };
    }),
    upload: vi.fn(async () => ({ input_id: "merged" })),
    checkout: vi.fn(async (_pid, _id, step, expectedRevision) => {
      if (expectedRevision !== revision) throw canvasError("project_changed");
      head = step;
      return { pid: "p", id: "d", head, revision: ++revision };
    }),
  };
  const store = createCanvasStore(port, async () => new Blob(["merged"], { type: "image/png" }));
  const state = store.getState();
  await state.openProject("p", "d");
  expect(store.getState().openProblem).toBeNull();
  const key = store.getState().active!;
  return { port, state, key, tab: () => store.getState().tabs[key] };
}

describe("canvas layer insertion", () => {
  it.each<{ source: string; target: string; edge: LayerInsertion; expected: string[] }>([
    { source: "a", target: "c", edge: "before", expected: ["b", "a", "c", "d"] },
    { source: "a", target: "c", edge: "after", expected: ["b", "c", "a", "d"] },
    { source: "d", target: "b", edge: "before", expected: ["a", "d", "b", "c"] },
    { source: "d", target: "b", edge: "after", expected: ["a", "b", "d", "c"] },
  ])("places $source $edge $target with the same order as the arrow controls", async ({ source, target, edge, expected }) => {
    const drag = await fixture();
    const arrows = await fixture();
    expect(canMoveLayer(drag.tab(), source, target, edge)).toBe(true);
    drag.state.moveLayer(drag.key, source, target, edge);

    const destination = expected.indexOf(source);
    const step = source === "a" ? 1 : -1;
    const arrowEdge = step === 1 ? "after" : "before";
    const order = () => arrows.tab().tags.layers.map((item) => item.id);
    for (let index = order().indexOf(source); index !== destination; index += step) {
      arrows.state.moveLayer(arrows.key, source, order()[index + step], arrowEdge);
    }
    expect(drag.tab().tags.layers.map((item) => item.id)).toEqual(order());
    expect(order().slice(0, 4)).toEqual(expected);
    expect(await drag.state.flush(drag.key)).toBe(true);
    expect(await arrows.state.flush(arrows.key)).toBe(true);
  });

  it("keeps the generation, history and saved state intact for blocked or unchanged positions", async () => {
    const { state, key, tab, port } = await fixture();
    const original = tab();
    for (const [source, target, edge] of [["a", "a", "before"], ["a", "b", "before"], ["b", "a", "after"]] as const) {
      expect(canMoveLayer(tab(), source, target, edge)).toBe(false);
      state.moveLayer(key, source, target, edge);
    }
    for (const [source, target] of [["a", "child"], ["child", "sibling"], ["locked", "a"], ["a", "missing"]]) {
      expect(canMoveLayer(tab(), source, target, "before")).toBe(false);
      expect(() => state.moveLayer(key, source, target, "before")).toThrow(expect.objectContaining({ code: "canvas_invalid_layer" }));
    }
    expect(await state.flush(key)).toBe(true);
    expect(tab()).toBe(original);
    expect(port.save).not.toHaveBeenCalled();
  });

  it("keeps the selected layer, subtree and filter attachment through one undoable edit", async () => {
    const { state, key, tab, port } = await fixture();
    state.changeView(key, { activeLayerId: "c" });
    const original = tab();
    state.moveLayer(key, "a", "group", "after");
    expect(tab().generation).toBe(original.generation + 1);
    expect(tab().layers.map((layer) => layer.id)).toEqual(["b", "c", "d", "locked", "filter", "group", "child", "sibling", "a"]);
    expect(await state.flush(key)).toBe(true);
    expect(tab().activeLayerId).toBe("c");
    expect(tab().layers.find((layer) => layer.id === "filter")?.meta.parentId).toBe("group");
    expect(port.save).toHaveBeenCalledOnce();
    expect(tab().history.steps).toHaveLength(2);
    await state.undoEdit(key, tab().generation);
    expect(tab().tags.layers).toEqual(original.tags.layers);
    expect(tab().activeLayerId).toBe("c");
  });

  it("refuses a stale local undo without overwriting the external document revision", async () => {
    const { state, key, tab, port } = await fixture();
    const original = tab();
    state.moveLayer(key, "a", "c", "after");
    expect(await state.flush(key)).toBe(true);
    const local = tab();
    const stored = await port.get("p", "d");
    const externalDocument = {
      ...stored.document,
      stack: stored.document.stack.map((node, index) => index === 0 ? { ...node, name: "External edit" } : node),
    };

    const undo = state.undoEdit(key, local.generation);
    const refusal = expect(undo).rejects.toMatchObject({ code: "project_changed" });
    const external = await port.save("p", "d", {
      baseStep: stored.head, document: externalDocument, reason: "edit",
    }, stored.revision);
    await refusal;

    expect(external.revision).toBeGreaterThan(local.revision);
    expect(port.checkout).toHaveBeenCalledExactlyOnceWith("p", "d", original.head, local.revision);
    expect(port.save).toHaveBeenNthCalledWith(1, "p", "d", expect.objectContaining({ baseStep: original.head }), original.revision);
    expect(port.save).toHaveBeenCalledTimes(2);
    expect(await port.get("p", "d")).toMatchObject({ ...external, active: external.head, document: externalDocument });
    expect(tab()).toMatchObject({ head: local.head, revision: local.revision, problem: { code: "project_changed" } });
    await state.reloadConflict(key);
    expect(tab()).toMatchObject({ head: external.head, revision: external.revision, lastEdit: null });
    expect(tab().layers[0].name).toBe("External edit");
  });
});
