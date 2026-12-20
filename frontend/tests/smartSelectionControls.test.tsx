import { crc32, deflateSync } from "node:zlib";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import RegionTools from "../src/components/canvas/region/RegionTools";
import { regionApi, vision, type Host, type VisionPort, type VisionStatus } from "../src/components/canvas/region/regionApi";
import { useRegion } from "../src/components/canvas/region/regionState";
import { art } from "../src/lib/art";
import i18n from "../src/lib/i18n";
import { SETTINGS_CHANGED } from "../src/lib/mcpBridge";

const size = { width: 3, height: 1 };
const bounds = { x: 1, y: 0, width: 1, height: 1 };
const rgba = (grays: number[]) => grays.flatMap((gray) => [gray, gray, gray, 255]);
const raster = (grays: number[]) => new Blob([JSON.stringify(rgba(grays))], { type: "image/png" });
const sourceImage = raster([64, 64, 64]);
const objectMask = raster([0, 255, 0]);
const manual = { mask: raster([255, 0, 0]), bounds: { ...bounds, x: 0 }, areas: 1 };

function grayscaleDepth() {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const framed = Buffer.alloc(data.length + 12);
    framed.writeUInt32BE(data.length);
    body.copy(framed, 4);
    framed.writeUInt32BE(crc32(body), framed.length - 4);
    return framed;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size.width);
  header.writeUInt32BE(size.height, 4);
  header[8] = 16;
  const bytes = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(Uint8Array.of(0, 0, 0, 0, 100, 0, 102))), chunk("IEND", new Uint8Array()),
  ]);
  return new Blob([Uint8Array.from(bytes)], { type: "image/png" });
}

function stubCanvas() {
  const drawn = new WeakMap<HTMLCanvasElement, Uint8ClampedArray>();
  vi.stubGlobal("createImageBitmap", async (blob: Blob) => ({
    ...size, data: Uint8ClampedArray.from(JSON.parse(await blob.text()) as number[]), close: vi.fn(),
  }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return {
      canvas: this,
      save: vi.fn(), restore: vi.fn(), fillRect: vi.fn(), clearRect: vi.fn(),
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      drawImage: ({ data }: ImageData) => drawn.set(this, data),
      putImageData: ({ data }: ImageData) => drawn.set(this, data),
      getImageData: () => ({ ...size, data: drawn.get(this) }),
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) {
    const data = drawn.get(this);
    if (!data) throw new Error("No pixels to encode");
    callback(new Blob([JSON.stringify(Array.from(data))], { type: "image/png" }));
  });
}

afterEach(() => {
  useRegion.setState({ documents: {} });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["text", "depth"] as const)("exposes %s-only Smart Select without changing the manual selection on a miss, error or stale result", async (mode) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error("Unexpected network request"));
  vi.stubGlobal("fetch", fetch);
  stubCanvas();
  vi.spyOn(art, "models").mockResolvedValue([]);
  vi.spyOn(regionApi, "file").mockResolvedValue(sourceImage);
  const capabilities: VisionStatus = {
    backend: "fixture", points: false, text: mode === "text", depth: mode === "depth", background: false,
  };
  const found = { ...size, masks: [{ input_id: "mask", bounds }], union_input_id: "mask" };
  const depthMap = { ...size, input_id: "depth", cached: false };
  const port = {
    status: vi.spyOn(vision, "status").mockResolvedValue(capabilities),
    select: vi.spyOn(vision, "select").mockRejectedValue(new Error("Points are disabled")),
    text: vi.spyOn(vision, "text").mockResolvedValue(found),
    depth: vi.spyOn(vision, "depth").mockResolvedValue(depthMap),
    input: vi.spyOn(vision, "input").mockResolvedValue(mode === "text" ? objectMask : grayscaleDepth()),
  } satisfies VisionPort;

  const mount = document.body.appendChild(document.createElement("div"));
  const root = createRoot(mount.appendChild(document.createElement("div")));
  const slot = () => mount.appendChild(document.createElement("div"));
  const viewport = slot();
  viewport.setAttribute("data-key-area", "canvas");
  const slots = { viewport, rail: slot(), options: slot(), properties: slot(), results: slot() };
  const setSelection = vi.fn<Host["setSelection"]>((selection) => {
    host = { ...host, selection };
    root.render(<RegionTools host={host} slots={slots} />);
  });
  const setTool = vi.fn<Host["setTool"]>((tool) => { host = { ...host, tool }; root.render(<RegionTools host={host} slots={slots} />); });
  let host: Host = {
    doc: { ...size, pid: "project", id: "document", sourceWork: "source", name: "picture", frame: null, layers: [
      { id: "base", name: "base", kind: "raster", x: 0, y: 0, visible: true, locked: false, opacity: 1, meta: {} },
    ] },
    viewport, tool: "rect", temporaryPan: false, activeLayerId: "base", selection: manual, setTool, setSelection,
    layerPixels: async () => sourceImage, toDocument: vi.fn((x, y) => ({ x, y })), toViewport: (point) => point,
    addLayer: vi.fn(), undoLastEdit: vi.fn(), setBusy: vi.fn(), setFrame: vi.fn(),
  };
  const render = () => act(async () => root.render(<RegionTools host={host} slots={slots} />));
  const openWithShortcut = () => viewport.dispatchEvent(new KeyboardEvent("keydown", {
    key: "s", code: "KeyS", bubbles: true, cancelable: true,
  }));
  const smartButton = () => slots.rail.querySelector<HTMLButtonElement>(`[aria-label="${i18n.t("canvasRegion.smart")}"]`);
  const submitButton = () => slots.options.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
  const edit = (index: number, value: string) => act(async () => {
    const input = slots.options.querySelectorAll("input")[index];
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: value }));
  });
  const submit = async () => {
    expect(submitButton().disabled).toBe(false);
    await act(async () => submitButton().click());
  };
  try {
    await render();
    expect(smartButton()).not.toBeNull();
    await act(async () => { if (mode === "text") smartButton()!.click(); else openWithShortcut(); });
    expect(setTool).toHaveBeenCalledExactlyOnceWith("smart");
    expect(slots.options.querySelectorAll("form")).toHaveLength(1);
    expect(slots.options.querySelectorAll("input")).toHaveLength(mode === "text" ? 1 : 2);
    expect(slots.options.textContent).not.toContain(i18n.t("canvasRegion.smartHint"));
    await act(async () => {
      for (const type of ["pointermove", "pointerdown", "pointerup"]) {
        viewport.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 0, bubbles: true }));
      }
    });
    expect(host.toDocument).not.toHaveBeenCalled();
    expect(port.select).not.toHaveBeenCalled();
    expect(port[mode]).not.toHaveBeenCalled();
    expect(setSelection).not.toHaveBeenCalled();

    if (mode === "text") {
      port.text.mockResolvedValueOnce({ ...size, masks: [], union_input_id: null });
      await edit(0, "boat");
    } else {
      await edit(1, "100");
      await edit(0, "101");
      expect(submitButton().disabled).toBe(true);
      await edit(1, "101");
    }
    await submit();
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(slots.options.querySelector('[role="status"]')?.textContent).toBe(i18n.t("canvasRegion.noInstances"));
    });
    expect(setSelection).not.toHaveBeenCalled();
    expect(host.selection).toBe(manual);

    port.text.mockResolvedValueOnce({ ...found, width: size.width + 1 });
    port.depth.mockResolvedValueOnce({ ...depthMap, width: size.width + 1 });
    port.input.mockClear();
    await submit();
    const docKey = JSON.stringify([host.doc.pid, host.doc.id, host.doc.sourceWork]);
    expect(useRegion.getState().documents[docKey].error).toMatchObject({ code: "region_size_mismatch" });
    expect(port.input).not.toHaveBeenCalled();
    expect(setSelection).not.toHaveBeenCalled();

    let resolve!: () => void;
    const late = new Promise<void>((release) => { resolve = release; });
    port.text.mockImplementationOnce(async () => { await late; return found; });
    port.depth.mockImplementationOnce(async () => { await late; return depthMap; });
    await submit();
    const request = port[mode].mock.lastCall![1];
    expect(request.aborted).toBe(false);
    if (mode === "text") {
      port.status.mockResolvedValue({ ...capabilities, text: false, background: true });
      await act(async () => { window.dispatchEvent(new CustomEvent(SETTINGS_CHANGED)); });
      expect(smartButton()).toBeNull();
      expect(slots.options.querySelector("form")).toBeNull();
      expect(openWithShortcut()).toBe(true);
    } else {
      host = { ...host, doc: { ...host.doc, sourceWork: "new-source" } };
      await render();
    }
    expect(request.aborted).toBe(true);
    await act(async () => resolve());
    expect(port.input).not.toHaveBeenCalled();
    expect(setSelection).not.toHaveBeenCalled();
    expect(host.selection).toBe(manual);

    if (mode === "text") {
      port.status.mockResolvedValue(capabilities);
      await act(async () => { window.dispatchEvent(new CustomEvent(SETTINGS_CHANGED)); });
      await edit(0, "boat");
    } else {
      await edit(0, "100");
      await edit(1, "100");
    }
    await submit();
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(setSelection).toHaveBeenCalledExactlyOnceWith({ mask: expect.any(Blob), bounds, areas: 1 });
    });
    expect(port[mode]).toHaveBeenCalledTimes(4);
    expect(port[mode]).toHaveBeenLastCalledWith(mode === "text" ? { source_work: "source", text: "boat" }
      : { source_work: "new-source", pid: "project" }, expect.any(AbortSignal));
    expect(port.input).toHaveBeenCalledExactlyOnceWith(mode === "text" ? "mask" : "depth", port[mode].mock.lastCall![1]);
    expect(await host.selection!.mask.text()).toBe(JSON.stringify(rgba([0, 255, 0])));
    expect(port.select).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    mount.remove();
  }
});
