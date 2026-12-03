import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import CanvasLayers from "../src/components/canvas/CanvasLayers";
import {
  acceptTextResult, applyText, maskSpec, stageText, stageTextRefinement, textMask, textSnapshot, verifyTextSource,
} from "../src/components/canvas/adjust/adjustApi";
import { DEFAULT_TEXT, readText, startTextSession, type TextDraft } from "../src/components/canvas/adjust/adjustState";
import { documentApi, documentTools } from "../src/components/canvas/canvasApi";
import { createCanvasStore, useCanvas } from "../src/components/canvas/canvasStore";
import type { CanvasNode, Descriptor, HashRef, MediaRef, StoredDocument } from "../src/components/canvas/canvasTypes";
import { api, WINDOW_ID } from "../src/lib/api";

const size = { width: 4, height: 2 };
const draft: TextDraft = {
  text: "Test", boxWidth: 4, anchor: { x: 0, y: 0 }, style: { ...DEFAULT_TEXT, opacity: 0.5, colour: "#804020", wider: 8 },
};
const options = { model: "test-model", prompt: "Ink", strength: 0.4 };
const png = new Blob([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAAAAABawyK/AAAAD0lEQVR4nGNgYGQAgQYGAAESAIKlDCieAAAAAElFTkSuQmCC"),
  byte => byte.charCodeAt(0))], { type: "image/png" });
const signal = () => new AbortController().signal;
const imageReply = () => new Response(png, { headers: { "Content-Type": "image/png" } });
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json" },
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};

async function fixture() {
  const raster: CanvasNode = {
    kind: "layer", name: "Original", visible: true, opacity: 1, x: 0, y: 0, op: "svg:src-over", png: { hash: "original" },
  };
  let head = "root";
  let revision = 1;
  const versions = new Map<string, Descriptor>([[head, { ...size, stack: [raster], merged: { hash: "merged" }, work_ids: ["source"] }]]);
  const steps: StoredDocument["steps"] = [{ id: head, parent: null, timestamp: 10, reason: "open" }];
  const toHash = (ref: MediaRef): HashRef => "hash" in ref ? ref : { hash: `hash-${ref.input_id}` };
  const tree = (nodes: CanvasNode<MediaRef>[]): CanvasNode[] => nodes.map(node => node.kind === "stack"
    ? { ...node, children: tree(node.children) } : { ...node, png: toHash(node.png) });
  let uploaded = 0;
  const port: typeof documentApi = {
    ...documentApi,
    discover: vi.fn(async () => new Set(documentTools)),
    get: vi.fn(async (pid, id, step) => ({ pid, id, head, revision, active: step ?? head,
      steps: [...steps], points: [], document: versions.get(step ?? head)! })),
    save: vi.fn(async (pid, id, body, expected) => {
      expect(expected).toBe(revision);
      expect(body.baseStep).toBe(head);
      const next = `step-${++revision}`;
      steps.push({ id: next, parent: head, timestamp: 10 + revision, reason: body.reason });
      versions.set(next, { ...body.document, stack: tree(body.document.stack), merged: toHash(body.document.merged) });
      head = next;
      return { pid, id, head, revision };
    }),
    checkout: vi.fn(async (pid, id, step, expected) => {
      expect(expected).toBe(revision);
      head = step;
      return { pid, id, head, revision: ++revision };
    }),
    upload: vi.fn(async () => ({ input_id: String(++uploaded) })),
    media: vi.fn(async () => png),
  };
  const store = createCanvasStore(port, vi.fn(async () => png));
  const state = store.getState();
  await state.openProject("project", "one");
  const key = store.getState().active!;
  const tab = () => store.getState().tabs[key];
  const addText = async () => {
    const { id } = state.addLayer(key, { kind: "text", name: draft.text, x: 1, y: 0, png, meta: {
      text: { text: draft.text, boxWidth: draft.boxWidth, style: draft.style, anchorOffset: { x: -1, y: 0 } },
    } });
    expect(await state.flush(key)).toBe(true);
    return id;
  };
  return { store, state, port, key, tab, addText };
}

function maskedPixels() {
  const data = new Uint8ClampedArray([
    0, 0, 0, 255, 1, 1, 1, 255, 0, 0, 0, 255, 0, 0, 0, 255,
    0, 0, 0, 255, 0, 0, 0, 255, 128, 128, 128, 255, 0, 0, 0, 255,
  ]);
  const put = vi.fn();
  const context = { drawImage: vi.fn(), getImageData: vi.fn(() => ({ data })), putImageData: put };
  const encodedSizes: number[][] = [];
  const fakeContext = function(this: HTMLCanvasElement) {
    return { ...context, canvas: this } as unknown as CanvasRenderingContext2D;
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(fakeContext as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function(this: HTMLCanvasElement, callback) {
    encodedSizes.push([this.width, this.height]);
    callback(png);
  });
  const close = vi.fn();
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ ...size, close })));
  return { data, put, close, encodedSizes };
}

function refineWire(layerId: string, replyPng: Response = imageReply()) {
  const placement = { insert: "above", layer_id: layerId, hide_on_accept: true };
  const fetch = vi.fn()
    .mockResolvedValueOnce(json({ ...size, id: "source", project: "project" }))
    .mockResolvedValueOnce(json({ task: "task", units: [{ job_id: "unit-1" }], placement }, 202))
    .mockResolvedValueOnce(replyPng);
  vi.stubGlobal("fetch", fetch);
  const watch = vi.spyOn(api, "watchJob").mockResolvedValue({ ...size, work: "result" });
  return { fetch, watch, placement };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("editable canvas text", () => {
  it("opens Add text from the Layers panel and returns keyboard focus on Escape without writing", async () => {
    const { tab, port } = await fixture();
    const previous = useCanvas.getState();
    const canvasTab = tab();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const i18n = createInstance();
    await i18n.init({ lng: "en", fallbackLng: "en", defaultNS: "t", resources: { en: { t: { canvas: { text: {
      add: "Add text", title: "Text layer", content: "Text",
    } } } } } });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    useCanvas.setState({ active: canvasTab.key, tabs: { [canvasTab.key]: canvasTab }, order: [canvasTab.key] });
    try {
      await act(async () => root.render(createElement(I18nextProvider, { i18n },
        createElement(CanvasLayers, { tab: canvasTab, properties: () => {} }))));
      const add = [...host.querySelectorAll("button")].find(button => button.textContent === "Add text")!;
      await act(async () => { add.click(); });
      const textarea = host.querySelector("textarea");
      expect(document.activeElement).toBe(textarea);
      await act(async () => { textarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
      expect(host.querySelector("textarea")).toBeNull();
      expect(document.activeElement).toBe(add);
      expect(useCanvas.getState().tabs[canvasTab.key].generation).toBe(0);
      expect(port.save).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      useCanvas.setState(previous, true);
      host.remove();
    }
  });

  it("sends the exact mask request, validates the JSON dimensions and follows the returned input", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ ...size, input_id: "mask1" })).mockResolvedValueOnce(imageReply())
      .mockResolvedValueOnce(json({ ...size, width: 3, input_id: "wrong" }));
    vi.stubGlobal("fetch", fetch);
    const spec = maskSpec(size, { ...draft, anchor: { x: 1.4, y: 1 } });
    expect(await textMask(spec, signal())).toBeInstanceOf(Blob);
    expect(fetch.mock.calls[0][0]).toMatch(/\/text\/mask$/);
    expect(fetch.mock.calls[0][1].headers["x-art-window"]).toBe(WINDOW_ID);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      width: 4, height: 2, text: "Test", x: 1, y: 1, box_width: 4, font: { family: "Onest" },
      size: 48, weight: 400, italic: false, align: "left", letter_spacing: 0, line_spacing: 1.3,
      outline_px: 0, opacity: 0.5, wider_px: 0,
    });
    expect(fetch.mock.calls[1][0]).toMatch(/\/inputs\/mask1$/);
    await expect(textMask(spec, signal())).rejects.toMatchObject({ code: "adjust_bad_reply" });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("uses only grayscale coverage for alpha, crops the bitmap and reconstructs a moved anchor", async () => {
    const { data, encodedSizes, close, put } = maskedPixels();
    const { tab } = await fixture();
    const snapshot = await textSnapshot(png, draft, maskSpec(size, draft), signal());
    expect(snapshot).toMatchObject({ png, x: 1, y: 0 });
    expect(put).toHaveBeenCalledWith({ data }, -1, -0);
    expect(encodedSizes).toEqual([[2, 2]]);
    expect([...data.slice(0, 8)]).toEqual([0, 0, 0, 0, 128, 64, 32, 1]);
    expect([...data.slice(24, 28)]).toEqual([128, 64, 32, 128]);
    const moved = { ...tab().layers[0], kind: "text" as const, x: 3, y: 5, meta: JSON.parse(JSON.stringify(snapshot.meta)) };
    expect(readText(moved)).toEqual({ ...draft, anchor: { x: 2, y: 5 } });
    expect(close).toHaveBeenCalledTimes(1);
    vi.mocked(createImageBitmap).mockResolvedValueOnce({ ...size, width: 3, close } as unknown as ImageBitmap);
    await expect(textSnapshot(png, draft, maskSpec(size, draft), signal())).rejects.toMatchObject({ code: "adjust_bad_reply" });
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("stages typed text locally, saves with one history step, then edits the same row with one step", async () => {
    const { store, state, port, key, tab } = await fixture();
    maskedPixels();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ ...size, input_id: "mask1" })).mockResolvedValueOnce(imageReply())
      .mockResolvedValueOnce(json({ ...size, input_id: "mask2" })).mockResolvedValueOnce(imageReply()));
    const add = startTextSession(tab(), null, store);
    const snapshot = await stageText(add, draft);
    expect(tab().generation).toBe(0);
    expect(port.save).not.toHaveBeenCalled();
    expect(await applyText(add, snapshot)).toBe(1);
    expect(await state.flush(key)).toBe(true);
    const layer = tab().layers[0];
    const edit = startTextSession(tab(), layer.id, store);
    expect(readText(layer)).toEqual(draft);
    maskedPixels();
    const changed = await stageText(edit, { ...draft, text: "Revised" });
    expect(port.save).toHaveBeenCalledTimes(1);
    expect(await applyText(edit, changed)).toBe(2);
    expect(await state.flush(key)).toBe(true);
    expect(tab().layers).toHaveLength(2);
    expect(tab().layers[0]).toMatchObject({ id: layer.id, kind: "text", name: "Revised" });
    expect(port.save).toHaveBeenCalledTimes(2);
    await state.close(key);
    expect(store.getState().tabs[key]).toBeUndefined();
    await state.openProject("project", "one");
    expect(readText(tab().layers[0])?.text).toBe("Revised");
  });

  it("stages a verified refine result without saving and accepts it above text with one Undo", async () => {
    const { store, state, port, key, tab, addText } = await fixture();
    const layerId = await addText();
    const base = tab();
    const { fetch, watch, placement } = refineWire(layerId);
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ ...size, close })));
    const session = startTextSession(base, layerId, store);
    const [result] = await stageTextRefinement(session, draft, options);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
      source_work: "source", pid: "project", text_layer_id: layerId, text: maskSpec(size, draft), options,
    });
    expect(fetch.mock.calls[2][0]).toMatch(/\/works\/result\/file$/);
    expect(watch.mock.calls[0][0]).toBe("unit-1");
    expect(result.placement).toEqual(placement);
    expect(close).toHaveBeenCalledTimes(1);
    expect(port.save).toHaveBeenCalledTimes(1);
    expect(tab().generation).toBe(base.generation);
    expect(tab().layers[0]).toMatchObject({ id: layerId, visible: true });
    const generation = await acceptTextResult(session, result, "Result");
    expect(generation).toBe(base.generation + 1);
    expect(await state.flush(key)).toBe(true);
    expect(tab().layers[0]).toMatchObject({ name: "Result", kind: "edit", x: 0, y: 0 });
    expect(tab().layers[1]).toMatchObject({ id: layerId, visible: false });
    expect(tab().descriptor.work_ids).toEqual(["source", "result"]);
    expect(port.save).toHaveBeenCalledTimes(2);
    await state.undoEdit(key, generation);
    expect(port.checkout).toHaveBeenCalledExactlyOnceWith("project", "one", base.head, expect.any(Number));
    expect(tab().layers[0]).toMatchObject({ id: layerId, visible: true });
    expect(tab().layers).toHaveLength(2);
    expect(tab().descriptor.work_ids).toEqual(["source"]);
  });

  it.each([{ id: "foreign" }, { project: "other" }, { height: 1 }])("refuses a mismatched source %o", async mismatch => {
    const { tab } = await fixture();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ ...size, id: "source", project: "project", ...mismatch })));
    await expect(verifyTextSource(tab().doc, signal())).rejects.toMatchObject({ code: "text_source_incompatible" });
  });

  it("refuses a derivative whose decoded PNG dimensions disagree with its job result", async () => {
    const { store, port, tab, addText } = await fixture();
    const layerId = await addText();
    refineWire(layerId);
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ ...size, width: 3, close: vi.fn() })));
    const session = startTextSession(tab(), layerId, store);
    await expect(stageTextRefinement(session, draft, options)).rejects.toMatchObject({ code: "text_source_incompatible" });
    expect(port.save).toHaveBeenCalledTimes(1);
    session.cancel();
  });

  it("cannot accept an already staged derivative after the saved revision changes", async () => {
    const { store, port, key, tab, addText } = await fixture();
    const layerId = await addText();
    refineWire(layerId);
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ ...size, close: vi.fn() })));
    const session = startTextSession(tab(), layerId, store);
    const [result] = await stageTextRefinement(session, draft, options);
    const current = tab();
    store.setState({ tabs: { [key]: { ...current, revision: current.revision + 1 } } });
    await expect(acceptTextResult(session, result, "Result")).rejects.toMatchObject({ code: "canvas_stale_action" });
    expect(port.save).toHaveBeenCalledTimes(1);
    expect(tab().layers[0]).toMatchObject({ id: layerId, visible: true });
    session.cancel();
  });

  it.each(["cancel", "selection", "revision", "geometry", "position", "incarnation"] as const)(
    "never writes after %s changes while rendering a text preview", async change => {
      const { store, state, port, key, tab, addText } = await fixture();
      const layerId = await addText();
      const original = tab();
      const session = startTextSession(original, layerId, store);
      const mask = deferred<Response>();
      const fetch = vi.fn().mockReturnValueOnce(mask.promise);
      vi.stubGlobal("fetch", fetch);
      const render = stageText(session, draft);
      const rejected = expect(render).rejects.toMatchObject({ name: "AbortError" });
      await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
      if (change === "cancel") session.cancel();
      if (change === "selection") {
        state.changeView(key, { activeLayerId: original.layers[1].id });
        state.changeView(key, { activeLayerId: layerId });
      }
      const changes = {
        revision: { revision: original.revision + 1 },
        geometry: { doc: { ...original.doc, width: original.doc.width + 1 } },
        position: { layers: [{ ...original.layers[0], x: original.layers[0].x + 1 }, ...original.layers.slice(1)] },
        incarnation: { incarnation: "different" },
      };
      if (change in changes) store.setState({ tabs: { [key]: { ...original, ...changes[change as keyof typeof changes] } } });
      mask.resolve(json({ ...size, input_id: "mask1" }));
      await rejected;
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(port.save).toHaveBeenCalledTimes(1);
      await expect(session.commit(() => { throw new Error("stale write"); }))
        .rejects.toMatchObject({ code: "canvas_stale_action" });
      session.cancel();
    },
  );

  it("cancels units learned after cancelling the refine POST and never starts a preview", async () => {
    const { store, port, tab, addText } = await fixture();
    const layerId = await addText();
    const response = deferred<Response>();
    const fetch = vi.fn().mockResolvedValueOnce(json({ ...size, id: "source" })).mockReturnValueOnce(response.promise);
    vi.stubGlobal("fetch", fetch);
    const watch = vi.spyOn(api, "watchJob");
    const cancel = vi.spyOn(api, "cancelJob").mockResolvedValue({ id: "unit", status: "cancelled" });
    const session = startTextSession(tab(), layerId, store);
    const run = stageTextRefinement(session, draft, options);
    const rejected = expect(run).rejects.toMatchObject({ code: "canvas_stale_action" });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    session.cancel();
    response.resolve(json({ task: "task", units: [{ job_id: "unit" }], placement: {
      insert: "above", layer_id: layerId, hide_on_accept: true,
    } }, 202));
    await rejected;
    expect(cancel).toHaveBeenCalledExactlyOnceWith("unit");
    expect(watch).not.toHaveBeenCalled();
    expect(port.save).toHaveBeenCalledTimes(1);
  });
});
