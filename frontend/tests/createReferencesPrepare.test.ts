import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art } from "../src/lib/art";
import "../src/components/create/createStore";
import { recallRefs, prepare, setCrop, useReferences } from "../src/components/create/sections/references/store";
import { bitmapOf, rendered } from "../src/components/create/sections/references/image";
import { PictureError, type Slot } from "../src/components/create/sections/references/logic";

vi.mock("../src/components/create/sections/references/image", () => ({ bitmapOf: vi.fn(), rendered: vi.fn() }));

const slot = (change: Partial<Slot> = {}): Slot => ({
  id: "s", source: { work: "w" }, width: 1000, height: 500, enabled: true, meaning: "none", crop: null, pad: null, offer: false,
  sent: { state: "pending" }, ...change,
});
const bitmap = (width: number, height: number) => ({ width, height }) as ImageBitmap;
const wait = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  useReferences.setState({ slots: [], detail: "normal", notice: null, undo: null });
});
afterEach(() => { vi.mocked(bitmapOf).mockReset(); vi.mocked(rendered).mockReset(); vi.restoreAllMocks(); });

describe("prepare", () => {
  it("marks a picture of known size ready as it is, without reading it", async () => {
    const read = vi.mocked(bitmapOf);
    useReferences.setState({ slots: [slot()] });
    await prepare("s");
    expect(useReferences.getState().slots[0].sent).toEqual({ state: "ready", ref: { work: "w" } });
    expect(read).not.toHaveBeenCalled();
  });

  it("fails again when the picture of a failed slot is still gone, and turns ready once it is back", async () => {
    const read = vi.mocked(bitmapOf).mockRejectedValueOnce(new PictureError("picture_gone"));
    useReferences.setState({ slots: [slot({ sent: { state: "failed", code: "picture_gone" } })] });
    await prepare("s");
    const failed = useReferences.getState().slots[0].sent;
    expect(failed.state === "failed" && failed.code).toBe("picture_gone");
    read.mockResolvedValueOnce(bitmap(1000, 500));
    await prepare("s");
    expect(useReferences.getState().slots[0].sent).toEqual({ state: "ready", ref: { work: "w" } });
  });

  it("reads a recalled picture for its size before anything is drawn from it", async () => {
    vi.mocked(bitmapOf).mockResolvedValue(bitmap(3000, 1500));
    const draw = vi.mocked(rendered).mockResolvedValue(new Blob(["x"]));
    vi.spyOn(art, "addInput").mockResolvedValue({ id: "in-1", width: 1, height: 1 });
    recallRefs([{ work: "w" }]);
    setCrop(useReferences.getState().slots[0].id, { x: 0, y: 0, w: 0.5, h: 0.5 });
    await vi.waitFor(() => expect(useReferences.getState().slots[0].sent.state).toBe("ready"));
    const now = useReferences.getState().slots[0];
    expect([now.width, now.height]).toEqual([3000, 1500]);
    expect(draw).toHaveBeenCalled();
    expect(draw.mock.calls[0][1]).toMatchObject({ from: { x: 0, y: 0, width: 1500, height: 750 } });
  });

  it("drops a stale answer: the later request wins", async () => {
    let release: (value: ImageBitmap) => void = () => undefined;
    vi.mocked(bitmapOf)
      .mockImplementationOnce(() => new Promise<ImageBitmap>((resolve) => { release = resolve; }))
      .mockResolvedValueOnce(bitmap(800, 600));
    useReferences.setState({ slots: [slot({ width: 0, height: 0 })] });
    const first = prepare("s");
    await wait();
    const second = prepare("s");
    await second;
    release(bitmap(100, 100));
    await first;
    const now = useReferences.getState().slots[0];
    expect([now.width, now.height]).toEqual([800, 600]);
    expect(now.sent).toEqual({ state: "ready", ref: { work: "w" } });
  });
});
