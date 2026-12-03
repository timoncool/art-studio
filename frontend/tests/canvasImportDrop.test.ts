import { crc32, deflateSync, inflateSync } from "node:zlib";
import { createInstance } from "i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canvasDrop } from "../src/components/canvas/canvasDrop";
import type { CanvasTab } from "../src/components/canvas/canvasStore";
import type { NewCanvasLayer } from "../src/components/canvas/canvasTypes";
import { WORK_DRAG } from "../src/components/create/feedLogic";
import { setCurrentProjectId } from "../src/components/projects/current";
import { art } from "../src/lib/art";

const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const color = [220, 50, 0, 255, 10, 200, 66, 255];
const grayscale = [30, 30, 30, 255, 240, 240, 240, 255];
const translucent = [220, 50, 0, 255, 10, 200, 66, 134];

function chunk(type: string, data: Uint8Array) {
  const bytes = new Uint8Array(data.length + 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  bytes.set(new TextEncoder().encode(type), 4);
  bytes.set(data, 8);
  view.setUint32(8 + data.length, crc32(bytes.subarray(4, 8 + data.length)));
  return bytes;
}

function png(pixels = color, corrupt = false) {
  const header = Uint8Array.of(0, 0, 0, pixels.length / 4, 0, 0, 0, 1, 8, 6, 0, 0, 0);
  const data = corrupt ? Uint8Array.of(1, 2, 3) : deflateSync(Uint8Array.of(0, ...pixels));
  return new File([signature, chunk("IHDR", header), chunk("IDAT", data), chunk("IEND", new Uint8Array())], "input.png", {
    type: "image/png",
  });
}

async function decodeFixture(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const header = new DataView(bytes.buffer);
  // Fixtures contain one unfiltered RGBA row and one IDAT chunk.
  const data = inflateSync(bytes.subarray(41, 41 + header.getUint32(33)));
  const width = header.getUint32(16);
  expect(data.length).toBe(width * 4 + 1);
  return { width, height: 1, pixels: new Uint8ClampedArray(data.subarray(1)), close: vi.fn() };
}

function transfer(files: File[] = [], types: Record<string, string> = {}) {
  return {
    files, types: [...Object.keys(types), ...(files.length ? ["Files"] : [])],
    items: files.map((file) => ({ kind: "file", type: file.type })), dropEffect: "none",
    getData: vi.fn((type: string) => types[type] ?? ""),
  } as unknown as DataTransfer;
}

function drag(data: DataTransfer, options: MouseEventInit = {}, type = "drop") {
  const event = new MouseEvent(type, { clientX: 11, clientY: 21, cancelable: true, ...options });
  return Object.assign(event, { dataTransfer: data }) as DragEvent;
}

function paste(data: DataTransfer) {
  return new ClipboardEvent("paste", { clipboardData: data, cancelable: true });
}

const translation = "Use one readable PNG of the required size.";
async function setup() {
  const i18n = createInstance();
  await i18n.init({ lng: "test", resources: { test: { translation: { canvas: {
    kind: { raster: "Picture", mask: "Mask" }, drop: { invalidImage: translation },
  } } } } });
  setCurrentProjectId("project");
  const parent = { id: "parent", kind: "raster", editable: true, node: { kind: "layer" } };
  const tab = {
    key: "tab", incarnation: "one", doc: { pid: "project", width: 2, height: 1, frame: null },
    activeLayerId: parent.id, layers: [parent],
  } as unknown as CanvasTab;
  const addLayer = vi.fn<(key: string, draft: NewCanvasLayer) => { id: string; generation: number }>(() => ({ id: "added", generation: 1 }));
  const state = { active: tab.key, tabs: { [tab.key]: tab }, addLayer, report: vi.fn() };
  const target = vi.fn();
  const action = canvasDrop({ key: tab.key, incarnation: tab.incarnation, pid: tab.doc.pid }, () => state, i18n.t, target,
    (x, y) => ({ x: (x - 10) / 2, y: (y - 20) / 2 }));
  const decode = vi.fn(decodeFixture);
  vi.stubGlobal("createImageBitmap", decode);
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  return { action, addLayer, decode, fetch, state, tab, target };
}

afterEach(() => {
  setCurrentProjectId(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("active Canvas image transfers", () => {
  it("shows eligible targets before the canvas is hovered", async () => {
    const { action, addLayer, decode, fetch, tab, target } = await setup();
    const work = transfer([], { [WORK_DRAG]: "work-1" });
    action.dragstart(drag(work, {}, "dragstart"));
    action.dragenter(drag(work, {}, "dragenter"));
    expect(target).not.toHaveBeenCalled();
    action.dragstart({ isTrusted: true, dataTransfer: work } as DragEvent);
    expect(target).toHaveBeenLastCalledWith({ layer: true, mask: true, active: null });
    expect(work.getData).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    action.clear();
    expect(target).toHaveBeenLastCalledWith(null);
    target.mockClear();

    const foreign = transfer([new File(["jpeg"], "example.jpg", { type: "image/jpeg" })]);
    action.dragenter(drag(foreign, {}, "dragenter"));
    expect(target).not.toHaveBeenCalled();
    const data = transfer([png()]);
    const readFiles = vi.fn(() => { throw new Error("Files are protected until drop"); });
    Object.defineProperty(data, "files", { get: readFiles });
    action.dragenter(drag(data, {}, "dragenter"));
    expect(target).toHaveBeenLastCalledWith({ layer: true, mask: true, active: null });
    action.dragover(drag(data, { altKey: true }, "dragover"));
    expect(target).toHaveBeenLastCalledWith({ layer: true, mask: true, active: "mask" });
    action.leave();
    expect(target).toHaveBeenLastCalledWith({ layer: true, mask: true, active: null });
    tab.layers[0].inheritedLock = true;
    action.refresh();
    expect(target).toHaveBeenLastCalledWith({ layer: true, mask: false, active: null });
    tab.activeLayerId = null;
    action.refresh();
    expect(target).toHaveBeenLastCalledWith({ layer: true, mask: false, active: null });
    tab.busy = true;
    action.refresh();
    expect(target).toHaveBeenLastCalledWith(null);
    action.clear();
    action.dragenter(drag(data, {}, "dragenter"));
    expect(target).toHaveBeenLastCalledWith(null);
    expect(readFiles).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
    expect(addLayer).not.toHaveBeenCalled();
    tab.busy = false;
    action.refresh();
    expect(target).toHaveBeenLastCalledWith({ layer: true, mask: false, active: null });
    action.abort();
    expect(target).toHaveBeenLastCalledWith(null);
  });

  it.each(["drop", "paste", "work"] as const)("claims one raster insertion from %s", async (source) => {
    const { action, addLayer, decode, fetch, target } = await setup();
    const file = png();
    const workId = "work-1";
    const data = source === "work" ? transfer([], { [WORK_DRAG]: workId, "text/uri-list": "https://example.invalid/ignored" }) : transfer([file]);
    fetch.mockResolvedValue(new Response(file, { headers: { "Content-Type": "image/png" } }));
    const drop = drag(data, { clientX: 13 });
    const event = source === "paste" ? paste(data) : drop;
    const bubble = vi.spyOn(event, "stopPropagation");
    if (source === "paste") {
      await action.paste(event as ClipboardEvent);
    } else {
      const hover = drag(data, {}, "dragover");
      action.dragover(hover);
      expect(hover.defaultPrevented).toBe(true);
      expect(data.dropEffect).toBe("copy");
      expect(target).toHaveBeenLastCalledWith({ layer: true, mask: false, active: "raster" });
      const pending = action.drop(drop);
      expect(target).toHaveBeenLastCalledWith(null);
      action.clear();
      await pending;
      expect(target).toHaveBeenLastCalledWith(null);
    }
    expect(event.defaultPrevented).toBe(true);
    expect(bubble).toHaveBeenCalledOnce();
    expect(decode).toHaveBeenCalledOnce();
    expect(addLayer).toHaveBeenCalledExactlyOnceWith("tab", expect.objectContaining({
      kind: "raster", name: "Picture", x: source === "paste" ? 0 : 1, y: 0,
      png: expect.any(Blob), workId: source === "work" ? workId : undefined,
    }));
    if (source === "work") {
      expect(fetch).toHaveBeenCalledExactlyOnceWith(art.fileUrl(workId), expect.objectContaining({ redirect: "error" }));
      expect(data.getData).toHaveBeenCalledExactlyOnceWith(WORK_DRAG);
    } else expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { pixels: grayscale, alpha: [30, 240] },
    { pixels: translucent, alpha: [255, 134] },
  ])("turns eligible mask pixels into PNG coverage at the document origin", async ({ pixels, alpha }) => {
    const { action, addLayer } = await setup();
    let data: Uint8ClampedArray;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      canvas: document.createElement("canvas"),
      drawImage: (image: Awaited<ReturnType<typeof decodeFixture>>) => { data = image.pixels; },
      getImageData: () => ({ data }),
      putImageData: ({ data: output }: ImageData) => { data = output; },
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(png([...data])));
    await action.drop(drag(transfer([png(pixels)]), { altKey: true, clientX: 13 }));
    expect(addLayer).toHaveBeenCalledExactlyOnceWith("tab", expect.objectContaining({ kind: "mask", parentId: "parent", x: 0, y: 0 }));
    const encoded = await decodeFixture(addLayer.mock.calls[0][1].png);
    expect([...encoded.pixels]).toEqual([255, 255, 255, alpha[0], 255, 255, 255, alpha[1]]);
  });

  it("uses live frame and parent eligibility, and ignores foreign MIME and editable paste", async () => {
    const { action, addLayer, decode, tab, target } = await setup();
    const data = transfer([png()]);
    tab.doc.frame = { x: 1, y: 0, width: 1, height: 1 };
    const outside = drag(data, {}, "dragover");
    const inside = drag(data, { altKey: true, clientX: 13 }, "dragover");
    action.dragover(inside);
    expect(target).toHaveBeenLastCalledWith({ layer: false, mask: true, active: "mask" });
    action.dragover(outside);
    expect(target).toHaveBeenLastCalledWith(null);
    expect(outside.defaultPrevented).toBe(false);
    action.dragenter(drag(data, {}, "dragenter"));
    action.dragover(outside);
    expect(target).toHaveBeenLastCalledWith({ layer: true, mask: true, active: null });
    expect(action.drop(drag(data))).toBeUndefined();
    expect(target).toHaveBeenLastCalledWith(null);
    tab.layers[0].editable = false;
    const locked = drag(data, { altKey: true, clientX: 13 });
    expect(action.drop(locked)).toBeUndefined();

    const foreign = drag(transfer([new File(["jpeg"], "example.jpg", { type: "image/jpeg" })]), { clientX: 13 });
    expect(action.drop(foreign)).toBeUndefined();
    expect(foreign.defaultPrevented).toBe(false);
    const input = document.createElement("textarea");
    input.addEventListener("paste", action.paste);
    const clipboard = paste(data);
    input.dispatchEvent(clipboard);
    expect(clipboard.defaultPrevented).toBe(false);
    expect(decode).not.toHaveBeenCalled();
    expect(addLayer).not.toHaveBeenCalled();
  });

  it.each(["corrupt", "multiple", "dimensions", "color", "work URL"])("reports a translated refusal for %s", async (kind) => {
    const { action, addLayer, fetch, state } = await setup();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(), getImageData: () => ({ data: Uint8ClampedArray.from(color) }),
    } as unknown as CanvasRenderingContext2D);
    const data = kind === "work URL" ? transfer([], { [WORK_DRAG]: "https://example.invalid/image.png" })
      : transfer(kind === "multiple" ? [png(), png()] : [png(kind === "dimensions" ? color.slice(0, 4) : color, kind === "corrupt")]);
    const event = drag(data, { altKey: kind === "dimensions" || kind === "color" });
    await action.drop(event);
    expect(event.defaultPrevented).toBe(true);
    expect(state.report).toHaveBeenCalledExactlyOnceWith("tab", expect.objectContaining({ message: translation, code: "canvas_invalid_png" }));
    expect(addLayer).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["abort", "project", "incarnation", "parent"] as const)("does not write when %s changes during decode", async (change) => {
    const { action, addLayer, decode, state, tab, target } = await setup();
    let finish!: (value: Awaited<ReturnType<typeof decodeFixture>>) => void;
    decode.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const file = png();
    const data = transfer([file]);
    action.dragenter(drag(data, {}, "dragenter"));
    expect(target).toHaveBeenLastCalledWith({ layer: true, mask: true, active: null });
    const pending = action.drop(drag(data, { altKey: change === "parent" }));
    expect(target).toHaveBeenLastCalledWith(null);
    await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
    if (change === "abort") action.abort();
    if (change === "project") setCurrentProjectId("other");
    if (change === "incarnation") state.tabs[tab.key] = { ...tab, incarnation: "two" };
    if (change === "parent") tab.layers = [];
    const image = await decodeFixture(file);
    finish(image);
    await pending;
    expect(image.close).toHaveBeenCalledOnce();
    expect(addLayer).not.toHaveBeenCalled();
    expect(state.report).not.toHaveBeenCalled();
    expect(target).toHaveBeenLastCalledWith(null);
  });
});
