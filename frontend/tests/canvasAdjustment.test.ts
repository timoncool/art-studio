import { inflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
  adjustBrightnessContrast, commitBrightnessContrast, readAdjustmentPng, resolveAdjustmentTarget, writeAdjustmentPng,
} from "../src/components/canvas/adjustments/brightnessContrast";
import { renderDocument } from "../src/components/canvas/canvasPixels";
import type { CanvasHost, CanvasLayer, CanvasNode, EditorDescriptor, EditorMetadata, HashRef } from "../src/components/canvas/canvasTypes";

const png = (base64: string) => new Blob([Uint8Array.from(atob(base64), value => value.charCodeAt(0))], { type: "image/png" });
const source = png("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAGklEQVR4nGNgaDjB+N+BqYFRUPYkg3bS9v8AMzIGRpQr934AAAAASUVORK5CYII=");
const palette = png("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAgMAAAF439UhAAAACVBMVEUA/wD/AAAAAP9s7qtnAAAAAnRSTlMBM9BYnW8AAAAOSURBVHicY2BgcGCYAAABVgDR2wA0JAAAAABJRU5ErkJggg==");
const rgb16 = png("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABEAIAAAAr0DSeAAAAFUlEQVR4nGNISU1Jq/+fkp6S8f8fACWiBqZNFJvvAAAAAElFTkSuQmCC");
const rgba16 = png("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABEAYAAACksqPJAAAAGUlEQVR4nGNISU1Jq//PwJiSnpLx/x/zZwA6FAedJ52NjQAAAABJRU5ErkJggg==");
const straight = [0, 128, 200, 1, 255, 64, 2, 128, 17, 29, 201, 0, 60, 127, 128, 255];
const adjusted = [0, 154, 255, 1, 255, 58, 0, 128, 0, 5, 255, 0, 52, 152, 154, 255];
const settings = { brightness: 10, contrast: 50 };

const node: Extract<CanvasNode<HashRef | Blob>, { kind: "layer" }> = {
  kind: "layer", name: "Raster", x: -3, y: 8, opacity: 0.4, visible: true, op: "svg:multiply", png: source,
};
const parent: CanvasLayer = {
  ...node, node, id: "parent", kind: "raster", meta: {}, depth: 0, siblings: ["filter", "other", "parent"],
  locked: false, editable: true, inheritedLock: false, rendered: true,
};
const own = { version: 1, kind: "brightness-contrast", brightness: -5, contrast: 3 };
const filter: CanvasLayer = {
  ...parent, id: "filter", kind: "filter", meta: { parentId: parent.id, adjustment: own },
};

function fakePort() {
  return {
    check: vi.fn(), prepare: vi.fn(async () => {}),
    addLayer: vi.fn<CanvasHost["addLayer"]>(async () => "new-filter"), patchLayer: vi.fn<CanvasHost["patchLayer"]>(async () => {}),
  };
}

describe("brightness and contrast pixels", () => {
  it("uses an exact neutral copy and applies the RGB formula without mutating alpha or the parent", async () => {
    const pixels = await readAdjustmentPng(source);
    if (!(pixels.rgba instanceof Uint8ClampedArray)) throw new Error("Expected RGBA8 fixture");
    expect([pixels.width, pixels.height]).toEqual([2, 2]);
    expect([...pixels.rgba]).toEqual(straight);
    const copy = adjustBrightnessContrast(pixels.rgba, { brightness: 0, contrast: 0 });
    expect(copy).not.toBe(pixels.rgba);
    expect([...copy]).toEqual(straight);
    expect([...adjustBrightnessContrast(pixels.rgba, settings)]).toEqual(adjusted);
    expect([...pixels.rgba]).toEqual(straight);
    const clamped = adjustBrightnessContrast(pixels.rgba, { brightness: 500, contrast: -500 });
    expect([...clamped]).toEqual([255, 255, 255, 1, 255, 255, 255, 128, 255, 255, 255, 0, 255, 255, 255, 255]);
  });

  it("writes those straight bytes to the PNG even when alpha is one or zero", async () => {
    const pixels = await readAdjustmentPng(source);
    if (!(pixels.rgba instanceof Uint8ClampedArray)) throw new Error("Expected RGBA8 fixture");
    const output = await writeAdjustmentPng({ ...pixels, rgba: adjustBrightnessContrast(pixels.rgba, settings) });
    expect(output.type).toBe("image/png");
    const bytes = await output.arrayBuffer();
    const info = new DataView(bytes);
    const idat = new Uint8Array(bytes, 41, info.getUint32(33));
    const expectedRows = [1, 0, 154, 255, 1, 255, 160, 1, 127, 1, 0, 5, 255, 0, 52, 147, 155, 255];
    expect([...inflateSync(idat)]).toEqual(expectedRows);
    expect([...(await readAdjustmentPng(output)).rgba]).toEqual(adjusted);
  });

  it("reads an interlaced packed palette PNG with per-entry alpha", async () => {
    const { rgba } = await readAdjustmentPng(palette);
    expect([...rgba]).toEqual([0, 255, 0, 1, 255, 0, 0, 51, 0, 0, 255, 255, 255, 0, 0, 51]);
  });

  it.each([
    { name: "RGB16", fixture: rgb16, color: 2, pixelBytes: 6, alphas: [65535, 65535],
      expected: [26356, 26357, 33422, 26358, 26359, 65535] },
    { name: "RGBA16", fixture: rgba16, color: 6, pixelBytes: 8, alphas: [1, 1011],
      expected: [26356, 26357, 33422, 1, 26358, 26359, 65535, 1011] },
  ])("preserves distinct 16-bit RGB values and exact alpha for $name", async ({ fixture, color, pixelBytes, alphas, expected }) => {
    const pixels = await readAdjustmentPng(fixture);
    expect(pixels.rgba).toBeInstanceOf(Uint16Array);
    expect([...pixels.rgba]).toEqual([25701, 25702, 32767, alphas[0], 25703, 25704, 65534, alphas[1]]);
    const port = fakePort();
    const target = { parent, settings };
    await commitBrightnessContrast(port, target, fixture, pixels, { brightness: 0, contrast: 0 }, "Brightness");
    expect(port.addLayer.mock.calls[0][0].png).toBe(fixture);
    await commitBrightnessContrast(port, target, fixture, pixels, { brightness: 1, contrast: 0 }, "Brightness");
    const bytes = await port.addLayer.mock.calls[1][0].png.arrayBuffer();
    const info = new DataView(bytes);
    expect([info.getUint8(24), info.getUint8(25)]).toEqual([16, color]);
    const row = inflateSync(new Uint8Array(bytes, 41, info.getUint32(33)));
    expect(row[0]).toBe(1);
    for (let i = 1 + pixelBytes; i < row.length; i++) row[i] += row[i - pixelBytes];
    expect(Array.from({ length: expected.length }, (_, i) => row.readUInt16BE(1 + i * 2))).toEqual(expected);
  });
});

describe("applying a child adjustment", () => {
  it("refuses locked targets and other visible filters but resolves an existing adjustment from either row", () => {
    const other = { ...filter, id: "other", meta: { parentId: parent.id } };
    expect(resolveAdjustmentTarget([{ ...parent, inheritedLock: true }], parent.id)).toBe("locked");
    expect(resolveAdjustmentTarget([{ ...parent, editable: false }], parent.id)).toBe("hidden");
    expect(resolveAdjustmentTarget([parent, filter, other], filter.id)).toBe("conflict");
    for (const selected of [parent.id, filter.id]) {
      expect(resolveAdjustmentTarget([parent, filter, { ...other, visible: false }], selected)).toEqual({
        parent, filter, settings: { brightness: -5, contrast: 3 },
      });
    }
  });

  it("inserts a neutral adjustment once, passing the unchanged parent PNG and origin", async () => {
    const port = fakePort();
    const encode = vi.fn(writeAdjustmentPng);
    const pixels = await readAdjustmentPng(source);
    await commitBrightnessContrast(port, { parent, settings }, source, pixels, { brightness: 0, contrast: 0 }, "Brightness", encode);
    expect(encode).not.toHaveBeenCalled();
    expect(port.patchLayer).not.toHaveBeenCalled();
    expect(port.addLayer).toHaveBeenCalledExactlyOnceWith({
      name: "Brightness", kind: "filter", parentId: parent.id, x: -3, y: 8, png: source,
      meta: { adjustment: { version: 1, kind: "brightness-contrast", brightness: 0, contrast: 0 } },
    });
  });

  it("edits the same row from the parent PNG while keeping filter visibility unchanged", async () => {
    const port = fakePort();
    const hiddenFilter = { ...filter, visible: false, editable: false };
    const encode = vi.fn(async () => source);
    await commitBrightnessContrast(port, { parent, filter: hiddenFilter, settings }, source, await readAdjustmentPng(source),
      settings, "Brightness", encode);
    expect(port.addLayer).not.toHaveBeenCalled();
    expect(port.patchLayer).toHaveBeenCalledExactlyOnceWith("filter", {
      x: -3, y: 8, png: source, meta: { adjustment: { version: 1, kind: "brightness-contrast", ...settings } },
    });
    expect(encode).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ rgba: Uint8ClampedArray.from(adjusted) }));
  });

  it.each(["encoding", "preparing"] as const)("never writes after cancellation or a target change while %s", async stage => {
    let live = true;
    const ensure = vi.fn(() => { if (!live) throw new Error("stale"); });
    const port = { ...fakePort(), check: ensure };
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const started = vi.fn();
    port.prepare.mockImplementation(async () => { if (stage === "preparing") { started(); await wait; } });
    const encode = vi.fn(async () => { if (stage === "encoding") { started(); await wait; } return source; });
    const task = commitBrightnessContrast(port, { parent, settings }, source, await readAdjustmentPng(source), settings, "Brightness", encode);
    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    live = false;
    release();
    await expect(task).rejects.toThrow("stale");
    expect(port.addLayer).not.toHaveBeenCalled();
    expect(port.patchLayer).not.toHaveBeenCalled();
  });

  it("renders the single replacement at the parent's origin with the parent blend and opacity", () => {
    const original = { ...node, png: { hash: "parent" } };
    const rendition = { ...node, opacity: 1, op: "svg:src-over", png: { hash: "filter" } };
    const doc = { width: 20, height: 20, stack: [rendition, original] } as EditorDescriptor;
    const tags: EditorMetadata = { version: 1, layers: [
      { id: "filter", kind: "filter", locked: false, meta: filter.meta },
      { id: "parent", kind: "raster", locked: false },
    ] };
    const draws: unknown[][] = [];
    const context = {
      canvas: { width: 20, height: 20 }, save: vi.fn(), restore: vi.fn(), resetTransform: vi.fn(), setTransform: vi.fn(),
      clearRect: vi.fn(), beginPath: vi.fn(), clip: vi.fn(), rect: vi.fn(), globalAlpha: 1, globalCompositeOperation: "",
      drawImage(image: string, x: number, y: number) { draws.push([image, x, y, this.globalAlpha, this.globalCompositeOperation]); },
    };
    const render = () => renderDocument(context as unknown as CanvasRenderingContext2D, doc, tags,
      ref => (ref as HashRef).hash as unknown as ImageBitmap, { scale: 1, x: 0, y: 0 });
    render();
    expect(draws).toEqual([["filter", -3, 8, 0.4, "multiply"]]);
    rendition.visible = false;
    draws.length = 0;
    render();
    expect(draws).toEqual([["parent", -3, 8, 0.4, "multiply"]]);
  });
});
