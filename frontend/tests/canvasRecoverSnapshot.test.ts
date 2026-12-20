import { afterEach, describe, expect, it, vi } from "vitest";
import { recoverSnapshot } from "../src/components/canvas/cutout/recoverSnapshot";
import { mergeCanvas, type CanvasTab } from "../src/components/canvas/canvasStore";
import { drawing, encodePng } from "../src/components/canvas/canvasPixels";
import { eraseStroke } from "../src/components/canvas/fabric/healDetail";

vi.mock("../src/components/canvas/canvasStore", () => ({ mergeCanvas: vi.fn() }));
vi.mock("../src/components/canvas/canvasPixels", () => ({ drawing: vi.fn(), encodePng: vi.fn() }));
vi.mock("../src/components/canvas/canvasApi", () => ({ documentApi: {}, canvasError: (code: string) => new Error(code) }));
vi.mock("../src/components/canvas/fabric/healDetail", () => ({ eraseStroke: vi.fn(), healWindow: () => ({}) }));
vi.mock("../src/lib/i18n", () => ({ default: { t: (key: string) => key } }));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const image = new Blob(["original"]);
const baseline = new Blob(["uncut"]);
const patch = new Blob(["restored"]);
const result = new Blob(["output"]);

function fixture() {
  const node = { kind: "layer", op: "svg:dst-out", visible: true, opacity: 1 };
  const layer = { kind: "mask", rendered: true, opacity: 1, node, meta: {} };
  const tab = {
    doc: { width: 10, height: 8 }, layers: [layer], descriptor: { stack: [node] }, tags: { layers: [{}] },
  } as unknown as CanvasTab;
  const before = new Uint8ClampedArray(10 * 8 * 4).fill(255);
  const now = before.slice();
  const alpha = (x: number, y: number) => (y * 10 + x) * 4 + 3;
  for (let x = 2; x < 7; x++) for (let y = 1; y < 5; y++) now[alpha(x, y)] = 0;
  now[alpha(3, 2)] = 255; // relocated object
  now[alpha(4, 2)] = 7; // antialiasing
  before[alpha(5, 2)] = 0; // transparency that predates cutting
  before[alpha(9, 7)] = now[alpha(9, 7)] = 0;
  const draw = vi.fn(), write = vi.fn();
  const inputs = [now, before];
  vi.mocked(drawing).mockImplementation((width, height) => {
    const data = inputs.shift();
    return {
      canvas: { width, height }, drawImage: draw, putImageData: write,
      createImageData: () => ({ data: new Uint8ClampedArray(width * height * 4) }),
      getImageData: () => ({ data }),
    } as unknown as CanvasRenderingContext2D;
  });
  vi.stubGlobal("createImageBitmap", vi.fn(async (blob: Blob) => ({
    ...(blob === patch ? { width: 5, height: 4 } : { width: 10, height: 8 }), close: vi.fn(),
  })));
  vi.mocked(mergeCanvas).mockResolvedValue(baseline);
  vi.mocked(eraseStroke).mockResolvedValue(patch);
  vi.mocked(encodePng).mockResolvedValue(result);
  return { tab, layer, node, now, draw, write };
}

describe("img2img snapshot of legacy cuts", () => {
  it("repairs only actual holes, not the object, soft edges or preexisting transparency", async () => {
    const { tab, node, draw, write } = fixture();
    await expect(recoverSnapshot(image, tab, vi.fn())).resolves.toBe(result);
    expect(node.visible).toBe(true);
    expect(vi.mocked(mergeCanvas).mock.calls[0][0].stack[0].visible).toBe(false);
    expect(eraseStroke).toHaveBeenCalledTimes(1);
    expect(vi.mocked(eraseStroke).mock.calls[0][2]).toEqual({ x: 2, y: 1, width: 5, height: 4 });
    const alpha = Array.from<number>(write.mock.calls[0][0].data).filter((_, i) => i % 4 === 3);
    expect(alpha).toEqual([255,255,255,255,255, 255,0,0,0,255, 255,255,255,255,255, 255,255,255,255,255]);
    expect(draw).toHaveBeenLastCalledWith({ width: 5, height: 4 }, 2, 1);
    expect(vi.mocked(drawing).mock.results[0].value.globalCompositeOperation).toBe("destination-over");
  });

  it.each(["opaque", "transparent", "tiny", "hidden", "grouped", "filled"])("skips %s images or masks", async which => {
    const { tab, now, layer, node } = fixture();
    if (which === "opaque") now.fill(255);
    if (which === "transparent") now.fill(0);
    if (which === "tiny") { now.fill(255); now[3] = 0; }
    if (which === "hidden") layer.rendered = false;
    if (which === "grouped") tab.layers[0].compositeParentId = "result";
    if (which === "filled") node.op = "svg:src-over";
    await expect(recoverSnapshot(image, tab, vi.fn())).resolves.toBe(image);
    expect(mergeCanvas).not.toHaveBeenCalled();
    expect(eraseStroke).not.toHaveBeenCalled();
    expect(encodePng).not.toHaveBeenCalled();
  });

  it("discards a late reply from a previous document", async () => {
    const { tab } = fixture();
    let stale = false;
    vi.mocked(eraseStroke).mockImplementationOnce(async () => { stale = true; return patch; });
    await expect(recoverSnapshot(image, tab, () => { if (stale) throw new Error("stale"); })).rejects.toThrow("stale");
    expect(encodePng).not.toHaveBeenCalled();
  });

  it("does not fall back to silently uploading an unrepaired image on failure", async () => {
    const { tab } = fixture();
    vi.mocked(eraseStroke).mockRejectedValueOnce(new Error("offline"));
    await expect(recoverSnapshot(image, tab, vi.fn())).rejects.toThrow("canvas.cutout.snapshotFailed");
    expect(encodePng).not.toHaveBeenCalled();
    expect(tab.descriptor.stack[0].visible).toBe(true);
  });
});
