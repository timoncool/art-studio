import { afterEach, describe, expect, it, vi } from "vitest";
import { BASE, WINDOW_ID } from "../src/lib/api";
import * as pixels from "../src/components/canvas/canvasPixels";
import { binaryStroke, eraseCrop, eraseStroke, healWindow } from "../src/components/canvas/fabric/healDetail";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Only IHDR is read before handing the payload to the mocked bitmap decoder.
function header(width: number, height: number) {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return btoa(String.fromCharCode(...bytes));
}

describe("local neural spot repair", () => {
  it("shifts the crop at edges and keeps the stroke at native scale", () => {
    const area = { x: 999, y: 799, width: 1, height: 1 };
    expect(healWindow(area, 1000, 800)).toEqual({ x: 488, y: 288, width: 512, height: 512 });
    expect(healWindow({ ...area, x: 0, y: 0 }, 33, 16)).toEqual({ x: 0, y: 0, width: 33, height: 16 });
    expect(healWindow({ x: 1100, y: 2300, width: 1600, height: 10 }, 4000, 4000))
      .toEqual({ x: 876, y: 1281, width: 2048, height: 2048 });
    expect(healWindow({ ...area, width: 2049 }, 5000, 5000)).toBeNull();
    expect(healWindow(area, 999, 799)).toBeNull();
  });

  it("uses coverage, not the colour of the brush, for the opaque server mask", () => {
    const rgba = new Uint8ClampedArray([255, 255, 255, 0, 0, 0, 0, 6, 200, 0, 0, 255]);
    expect(binaryStroke(rgba)).toBe(2);
    expect([...rgba]).toEqual([0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255]);
  });

  it("sends raw PNG base64 and clips the RGB patch to the original soft stroke", async () => {
    const bitmap = { width: 512, height: 512, close: vi.fn() };
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(bitmap));
    const send = vi.fn().mockResolvedValue(Response.json({ image_png: header(512, 512) }));
    vi.stubGlobal("fetch", send);
    const source = document.createElement("canvas");
    source.width = 800; source.height = 900;
    const stroke = document.createElement("canvas");
    const patch = {
      getImageData: () => ({ data: new Uint8ClampedArray([64, 1, 4, 125]) }),
      drawImage: vi.fn(), globalCompositeOperation: "source-over",
    };
    const mask = { canvas: {}, fillRect: vi.fn(), putImageData: vi.fn() };
    const image = { canvas: {}, drawImage: vi.fn() };
    vi.spyOn(pixels, "pixelContext").mockReturnValue(patch as unknown as CanvasRenderingContext2D);
    vi.spyOn(pixels, "drawing").mockReturnValueOnce(mask as unknown as CanvasRenderingContext2D)
      .mockReturnValueOnce(image as unknown as CanvasRenderingContext2D);
    const result = new Blob(["layer"]);
    vi.spyOn(pixels, "encodePng").mockImplementation(async c => c === stroke ? result :
      new Blob([c === image.canvas ? "img" : "ink"], { type: "image/png" }));
    const check = vi.fn();
    expect(await eraseStroke(source, stroke, { x: 799, y: 899, width: 1, height: 1 }, check, "bounds")).toBe(result);
    expect(check).toHaveBeenCalledTimes(2);
    expect(image.drawImage).toHaveBeenCalledWith(source, 288, 388, 512, 512, 0, 0, 512, 512);
    expect(mask.putImageData).toHaveBeenCalledWith(expect.anything(), 511, 511);
    expect(send).toHaveBeenCalledExactlyOnceWith(BASE + "/vision/erase", {
      method: "POST", headers: expect.any(Headers),
      body: JSON.stringify({ image_png: btoa("img"), mask_png: btoa("ink") }),
    });
    const headers = send.mock.calls[0][1].headers as Headers;
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("x-art-window")).toBe(WINDOW_ID);
    expect(patch.globalCompositeOperation).toBe("source-in");
    expect(patch.drawImage).toHaveBeenCalledWith(bitmap, 511, 511, 1, 1, 0, 0, 1, 1);
    expect(bitmap.close).toHaveBeenCalledOnce();
  });

  it("rejects the wrong geometry or unavailable model without a synthetic patch", async () => {
    const decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ image_png: header(512, 511) }))
      .mockResolvedValueOnce(Response.json({ error: "model_missing" }, { status: 503 })));
    await expect(eraseCrop("img", "mask", 512, 512)).rejects.toMatchObject({ code: "canvas_invalid_png" });
    await expect(eraseCrop("img", "mask", 512, 512)).rejects.toMatchObject({ code: "model_missing" });
    expect(decode).not.toHaveBeenCalled();
  });
});
