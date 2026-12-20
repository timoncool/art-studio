import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { transferImages, transferLink } from "../src/components/create/imageTransfer";

const tx = vi.hoisted(() => ({ progress: vi.fn(), finish: vi.fn(), fail: vi.fn(), cancel: vi.fn() }));
const start = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/transfers", () => ({ startTransfer: (options: unknown) => { start(options); return tx; } }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function handOffs() {
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    names.push(this.download);
  });
  return names;
}

it("records each browser hand-off, but not the failed item of a batch", async () => {
  const files = handOffs();
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(new Response("one", { headers: { "Content-Type": "image/jxl" } }))
    .mockResolvedValueOnce(new Response("two", { headers: { "Content-Type": "image/png" } })));
  await expect(transferImages([
    { name: "a.jxl", work: "a", source: "/a" },
    { name: "b.jxl", work: "b", source: "/b" },
  ])).rejects.toThrow("image/png");
  expect(start).toHaveBeenCalledWith({ kind: "image", name: "a.jxl", total: 2 });
  expect(files).toEqual(["a.jxl"]);
  expect(tx.progress.mock.calls).toEqual([[1]]);
  expect(tx.fail).toHaveBeenCalledOnce();
  expect(tx.finish).not.toHaveBeenCalled();
});

it.each([
  ["image/gif", "steps-x.gif"], ["video/mp4", "steps-x.mp4"], ["image/webp", "steps-x.webp"],
  ["image/jph", "x.jph"], ["image/jpeg", "x.jpg"], ["image/png", "batch.png"], ["image/avif", ""],
])("transfers a viewer link only on activation: %s", async (type, name) => {
  const files = handOffs();
  const fetch = vi.fn().mockResolvedValue(new Response("encoded", { headers: { "Content-Type": type } }));
  vi.stubGlobal("fetch", fetch);
  const mount = document.createElement("div");
  const root = createRoot(mount);
  try {
    act(() => root.render(<a href="/specific-export?quality=87" download={name || true}
      onClick={event => transferLink(event, "x")}>export</a>));
    expect(start).not.toHaveBeenCalled();
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => { mount.querySelector("a")!.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(fetch).toHaveBeenCalledWith("/specific-export?quality=87");
    expect(start).toHaveBeenCalledWith({ kind: "image", work: "x", name: name || "x", total: 1 });
    await vi.waitFor(() => expect(tx.finish).toHaveBeenCalledOnce());
    expect(files).toEqual([name || "x.avif"]);
    expect(tx.progress).toHaveBeenCalledWith(1);
    expect(tx.fail).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it("reports HTTP and local encoding failures without handing a broken file to the browser", async () => {
  const names = handOffs();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
  await expect(transferImages([{ name: "a.png", source: "/a" }])).rejects.toThrow("404");
  await expect(transferImages([{ name: "a-edit.png", source: async () => { throw new Error("encoding"); } }])).rejects.toThrow("encoding");
  expect(tx.fail).toHaveBeenCalledTimes(2);
  expect(tx.finish).not.toHaveBeenCalled();
  expect(names).toEqual([]);
});
