import { expect, it, onTestFinished, vi } from "vitest";
import { canvasError, documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { listenForCanvasClose, type CanvasCloseBlock } from "../src/components/canvas/canvasCloseGuard";
import { createCanvasStore } from "../src/components/canvas/canvasStore";
import type { StoredDocument } from "../src/components/canvas/canvasTypes";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, refuse) => { resolve = accept; reject = refuse; });
  return { promise, resolve, reject };
}

function documentFixture(id: string): StoredDocument {
  return {
    pid: "project", id, head: "root", active: "root", revision: 1,
    document: {
      width: 20, height: 18, merged: { hash: "merged" }, work_ids: [id],
      stack: [{ kind: "layer", name: id, visible: true, opacity: 1, x: 0, y: 0, op: "svg:src-over", png: { hash: id } }],
    },
    steps: [{ id: "root", parent: null, timestamp: 100, reason: "open" }], points: [],
  };
}

async function fixture() {
  const docs = new Map(["active", "background"].map((id) => [id, documentFixture(id)]));
  const activeSave = deferred<void>();
  const backgroundSave = deferred<void>();
  const gates = new Map([["active", activeSave], ["background", backgroundSave]]);
  let revision = 1;
  const getDocument = (pid: string, id: string) => {
    const doc = docs.get(id);
    if (!doc || doc.pid !== pid) throw new Error(`Unexpected document: ${pid}/${id}`);
    return doc;
  };
  const save = vi.fn<typeof documentApi.save>(async (pid, id, body, expected) => {
    const doc = getDocument(pid, id);
    const gate = gates.get(id);
    if (!gate || expected !== revision || body.baseStep !== doc.head) throw new Error("Unexpected save base");
    const layer = body.document.stack[0];
    const merged = body.document.merged;
    if (layer.kind !== "layer" || !("hash" in layer.png) || !("hash" in merged)) throw new Error("Expected a metadata edit");
    await gate.promise;
    const head = `step-${++revision}`;
    const document = { ...body.document, stack: [{ ...layer, png: layer.png }], merged };
    const steps = [...doc.steps, { id: head, parent: doc.head, timestamp: 100 + revision, reason: body.reason }];
    docs.set(id, { ...doc, head, active: head, revision, document, steps });
    return { pid, id, head, revision };
  });
  const store = createCanvasStore({
    ...documentApi,
    discover: async () => new Set(documentTools),
    get: async (pid, id, step) => {
      const doc = getDocument(pid, id);
      if (step !== undefined && step !== doc.head) throw new Error(`Unexpected history step: ${step}`);
      return { ...doc, revision };
    },
    save,
  });
  const state = store.getState();
  await state.openProject("project", "active");
  await state.openProject("project", "background");
  const [active, background] = store.getState().order;
  expect(store.getState().order).toHaveLength(2);
  state.focus(active);
  const tab = (key: string) => store.getState().tabs[key];
  const edit = (key: string) => state.patchLayer(key, tab(key).layers[0].id, { name: "Draft" });

  const flush = vi.fn(state.flush);
  store.setState({ flush });
  const invoke = vi.fn<(command: string, args: { id: string; ready: boolean }) => Promise<boolean | null>>(async () => true);
  const report = vi.fn<(block: CanvasCloseBlock | null) => void>();
  const inert = document.body.inert;
  document.body.inert = false;
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const cleanup = listenForCanvasClose(store.getState, report);
  if (!cleanup) throw new Error("Canvas close listener was not installed");
  onTestFinished(() => {
    cleanup();
    document.body.inert = inert;
    vi.unstubAllGlobals();
  });
  const dispatch = (type: "request" | "timeout", id: string) =>
    window.dispatchEvent(new CustomEvent(`art:canvas-close-${type}`, { detail: id }));
  return { active, background, activeSave, backgroundSave, cleanup, dispatch, edit, flush, invoke, report, save, state, tab };
}

it("blocks closing until all drafts are durable", async () => {
  const { active, background, activeSave, backgroundSave, dispatch, edit, flush, invoke, report, save, tab } = await fixture();
  edit(active);
  edit(background);
  dispatch("request", "41");
  dispatch("request", "41");
  dispatch("request", "42");

  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][1]).toBe("active");
  expect(invoke).not.toHaveBeenCalled();
  expect(report.mock.calls).toEqual([[null]]);

  activeSave.resolve();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[1][1]).toBe("background");
  expect(tab(active)).toMatchObject({ generation: 1, saved: 1 });
  expect(tab(background)).toMatchObject({ generation: 1, saved: 0 });
  expect(invoke).not.toHaveBeenCalled();

  backgroundSave.resolve();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith("canvas_close_reply", { id: "41", ready: true }));
  expect(tab(background)).toMatchObject({ generation: 1, saved: 1, pendingHistory: null });
  expect(flush.mock.calls).toEqual([[active], [background], [active], [background]]);
  expect(save).toHaveBeenCalledTimes(2);
});

it("reports the original background save error and retains the draft", async () => {
  const { active, background, activeSave, backgroundSave, dispatch, edit, invoke, report, save, tab } = await fixture();
  edit(active);
  edit(background);
  dispatch("request", "43");
  activeSave.resolve();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  backgroundSave.reject(canvasError("document_superseded", "Background head changed"));

  await vi.waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith("canvas_close_reply", { id: "43", ready: false }));
  expect(report.mock.calls).toEqual([[null], [{ reason: "save", key: background, code: "document_superseded" }]]);
  expect(tab(background)).toMatchObject({
    head: "root", generation: 1, saved: 0, layers: [{ name: "Draft" }],
    problem: { code: "document_superseded", detail: "Background head changed" },
  });
  expect(document.body.inert).toBe(false);
});

it("refuses to close if a background tab is reopened during the active save", async () => {
  const { active, background, activeSave, dispatch, edit, invoke, report, save, state, tab } = await fixture();
  const original = tab(background).incarnation;
  edit(active);
  dispatch("request", "44");
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));

  await state.close(background);
  await state.openProject("project", "background");
  expect(tab(background).incarnation).not.toBe(original);
  activeSave.resolve();

  await vi.waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith("canvas_close_reply", { id: "44", ready: false }));
  expect(report.mock.calls).toEqual([[null], [{ reason: "pending", key: background }]]);
  expect(tab(active)).toMatchObject({ generation: 1, saved: 1, layers: [{ name: "Draft" }] });
  expect(save).toHaveBeenCalledTimes(1);
});

it("does not reply after the matching timeout expires during a save", async () => {
  const { active, activeSave, dispatch, edit, flush, invoke, report, save, tab } = await fixture();
  edit(active);
  dispatch("request", "45");
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  dispatch("timeout", "46");
  expect(report.mock.calls).toEqual([[null]]);
  dispatch("timeout", "45");
  expect(report.mock.calls).toEqual([[null], [{ reason: "timeout" }]]);

  activeSave.resolve();
  await flush.mock.results[1].value;
  // The listener resumes after the guard's verification and its pending-promise cleanup.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(tab(active)).toMatchObject({ generation: 1, saved: 1 });
  expect(invoke).not.toHaveBeenCalled();
  expect(document.body.inert).toBe(false);
});

it.each(["timeout", "cleanup"] as const)("releases inert input on %s without writing clean tabs", async (release) => {
  const { cleanup, dispatch, flush, invoke, report, save } = await fixture();
  invoke.mockResolvedValue(null);
  dispatch("request", "47");
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith("canvas_close_reply", { id: "47", ready: true }));
  const input = () => window.dispatchEvent(new KeyboardEvent("keydown", { cancelable: true }));
  expect(document.body.inert).toBe(true);
  expect(input()).toBe(false);

  dispatch("timeout", "48");
  expect(document.body.inert).toBe(true);
  expect(report.mock.calls).toEqual([[null]]);
  if (release === "timeout") {
    dispatch("timeout", "47");
    expect(report.mock.calls).toEqual([[null], [{ reason: "timeout" }]]);
  } else {
    cleanup();
    dispatch("timeout", "47");
    dispatch("request", "49");
    expect(report.mock.calls).toEqual([[null]]);
  }
  expect(document.body.inert).toBe(false);
  expect(input()).toBe(true);
  expect(flush).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});
