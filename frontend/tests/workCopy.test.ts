import { afterEach, describe, expect, it, vi } from "vitest";
import { art } from "../src/lib/art";
import { copyWorkImage } from "../src/lib/workCopy";

class FakeClipboardItem {
  readonly items: Record<string, Blob>;
  constructor(items: Record<string, Blob>) { this.items = items; }
}

function stubClipboard() {
  const written: FakeClipboardItem[] = [];
  vi.stubGlobal("ClipboardItem", FakeClipboardItem);
  vi.stubGlobal("navigator", { clipboard: { write: vi.fn(async (items: FakeClipboardItem[]) => { written.push(...items); }) } });
  return written;
}

const answer = (blob: Blob, ok = true, status = 200) =>
  vi.fn(async () => ({ ok, status, statusText: ok ? "OK" : "Not Found", blob: async () => blob }) as unknown as Response);

describe("copyWorkImage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("copies PNG bytes as they are", async () => {
    const written = stubClipboard();
    const blob = new Blob(["png"], { type: "image/png" });
    const fetchMock = answer(blob);
    vi.stubGlobal("fetch", fetchMock);
    await copyWorkImage("w1");
    expect(fetchMock.mock.calls[0]).toEqual([art.fileUrl("w1")]);
    expect(written[0].items["image/png"]).toBe(blob);
  });

  it("converts another picture type to PNG before copying", async () => {
    const written = stubClipboard();
    vi.stubGlobal("fetch", answer(new Blob(["webp"], { type: "image/webp" })));
    const bitmap = { width: 2, height: 3, close: vi.fn() };
    const drawImage = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => bitmap));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback: BlobCallback, type?: string) {
      callback(new Blob(["png"], { type: type ?? "image/png" }));
    });
    await copyWorkImage("w1");
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0);
    expect(bitmap.close).toHaveBeenCalledTimes(1);
    expect(written).toHaveLength(1);
    expect(written[0].items["image/png"].type).toBe("image/png");
  });

  it.each(["no-context", "draw", "null-blob", "empty-blob"])("releases the bitmap and leaves the clipboard unchanged on %s", async failure => {
    const written = stubClipboard();
    const bitmap = { width: 2, height: 3, close: vi.fn() };
    vi.stubGlobal("fetch", answer(new Blob(["webp"], { type: "image/webp" })));
    vi.stubGlobal("createImageBitmap", vi.fn(async () => bitmap));
    const drawImage = () => { if (failure === "draw") throw new Error("draw failed"); };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      failure === "no-context" ? null : { drawImage } as unknown as CanvasRenderingContext2D,
    );
    const encode = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => {
      callback(failure === "null-blob" ? null : new Blob([]));
    });
    await expect(copyWorkImage("w1")).rejects.toThrow(
      failure === "draw" ? "draw failed" : failure === "no-context" ? "canvas_unavailable" : "png_encode_failed",
    );
    if (failure === "draw" || failure === "no-context") expect(encode).not.toHaveBeenCalled();
    expect(bitmap.close).toHaveBeenCalledTimes(1);
    expect(written).toHaveLength(0);
  });

  it("fails when the service answers with an error", async () => {
    const written = stubClipboard();
    vi.stubGlobal("fetch", answer(new Blob([]), false, 404));
    await expect(copyWorkImage("w1")).rejects.toThrow("404");
    expect(written).toHaveLength(0);
  });
});
