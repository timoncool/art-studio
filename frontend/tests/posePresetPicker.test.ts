import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PoseReference } from "../src/components/pose/PoseReference";
import PosePresetPicker from "../src/components/pose/PosePresetPicker";
import { poseApi, type PoseScene } from "../src/components/pose/poseApi";
import { BASE, WINDOW_ID } from "../src/lib/api";
import "../src/lib/i18n";

const presets = [{ id: "standing", label: "Standing" }, { id: "walking", label: "Walking" }];
const point = { x: 0.32, y: 0.25, z: 0, confidence: 1 };
const standing: PoseScene = {
  width: 512, height: 768, people: [{
    joints: { nose: point }, left_hand: [point, ...Array<null>(20).fill(null)], right_hand: null,
  }],
};
const walking: PoseScene = {
  ...standing, people: [{ joints: { nose: { ...point, x: 0.41 } }, left_hand: null, right_hand: null }],
};
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAGklEQVR4nGNgaDjB+N+BqYFRUPYkg3bS9v8AMzIGRpQr934AAAAASUVORK5CYII="),
  byte => byte.charCodeAt(0));
const png = () => new Response(PNG, { headers: { "Content-Type": "image/png" } });
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { "Content-Type": "application/json" },
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};

describe("pose picker wire contract", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the list and encoded preset ID and sends exactly the scene to the PNG endpoint", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json(presets)).mockResolvedValueOnce(json(standing)).mockResolvedValueOnce(png());
    vi.stubGlobal("fetch", fetch);
    const { signal } = new AbortController();
    expect(await poseApi.presets(signal)).toEqual(presets);
    expect(await poseApi.preset("standing/extra", signal)).toEqual(standing);
    expect(new Uint8Array(await (await poseApi.render(standing, signal)).arrayBuffer())).toEqual(PNG);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      BASE + "/pose/presets", BASE + "/pose/presets/standing%2Fextra", BASE + "/pose/render",
    ]);
    for (const [, init] of fetch.mock.calls) {
      expect(init.signal).toBe(signal);
      expect(init.headers.get("x-art-window")).toBe(WINDOW_ID);
    }
    const request = fetch.mock.calls[2][1];
    expect(request.method).toBe("POST");
    expect(request.headers.get("Accept")).toBe("image/png");
    expect(request.headers.get("Content-Type")).toBe("application/json");
    expect(JSON.parse(request.body)).toEqual({ scene: standing });
  });

  it("rejects a malformed scene and a non-PNG payload with a successful HTTP status", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(json({ ...standing, people: [{ joints: {}, left_hand: [], right_hand: null }] }))
      .mockResolvedValueOnce(new Response("wrong", { headers: { "Content-Type": "image/png" } })));
    const { signal } = new AbortController();
    await expect(poseApi.preset("standing", signal)).rejects.toMatchObject({ code: "pose_bad_response" });
    await expect(poseApi.render(standing, signal)).rejects.toMatchObject({ code: "pose_bad_response" });
  });
});

describe("pose preset picker", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onPick = vi.fn<(scene: PoseScene, bitmap: Blob) => void>();
  const radio = (index: number) => host.querySelectorAll<HTMLButtonElement>('[role="radio"]')[index];
  const trigger = () => host.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  const button = (label: string) => [...host.querySelectorAll("button")].find(element => element.textContent === label)!;
  const click = async (element: HTMLElement) => act(async () => element.click());
  const open = async () => {
    await act(async () => root.render(createElement(PosePresetPicker, { onPick })));
    await click(trigger());
  };
  const markImageLoaded = async () => act(async () => { host.querySelector("img")!.dispatchEvent(new Event("load")); });

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    onPick.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("passes the confirmed PNG to the references workflow without a second render and invalidates it after an edit", async () => {
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:pose");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const fetch = vi.fn().mockResolvedValueOnce(json(presets)).mockResolvedValueOnce(json(standing))
      .mockResolvedValueOnce(png()).mockResolvedValueOnce(png());
    vi.stubGlobal("fetch", fetch);
    const add = vi.fn<(files: Blob[]) => Promise<void>>().mockResolvedValue(undefined);
    await act(async () => root.render(createElement(PoseReference, { add, disabled: false })));
    await click(trigger());
    await click(radio(0));
    await markImageLoaded();
    await click(button("Use pose"));
    await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(createUrl.mock.calls[1][0]).toBe(createUrl.mock.calls[0][0]);
    await click(button("Add as reference"));
    expect(add).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ name: "pose.png", type: "image/png", size: PNG.length })]);
    const x = host.querySelector<HTMLInputElement>('input[type="range"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(x, "0.45");
      x.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button("Add as reference").disabled).toBe(true);
    await act(async () => { await new Promise((done) => setTimeout(done, 175)); });
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(JSON.parse(fetch.mock.calls[3][1].body).scene.people[0].joints.nose.x).toBe(0.45);
    expect(button("Add as reference").disabled).toBe(false);
  });

  it("ignores the late first PNG, keeps keyboard focus in the list, and only passes the second scene on confirmation", async () => {
    const first = deferred<Response>();
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValueOnce("blob:walking");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    let oldSignal: AbortSignal | null | undefined;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith("/standing")) return json(standing);
      if (url.endsWith("/walking")) return json(walking);
      if (url.endsWith("/pose/presets")) return json(presets);
      const { scene } = JSON.parse(String(init?.body)) as { scene: PoseScene };
      if (scene.people[0].joints.nose.x === point.x) {
        oldSignal = init?.signal;
        return first.promise;
      }
      return png();
    }));
    await open();
    expect(document.activeElement).toBe(radio(0));
    await click(radio(0));
    expect(oldSignal?.aborted).toBe(false);
    await act(async () => { radio(0).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
    expect(document.activeElement).toBe(radio(1));
    expect(radio(1).getAttribute("aria-checked")).toBe("true");
    expect(oldSignal?.aborted).toBe(true);
    expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:walking");
    await act(async () => first.resolve(png()));
    expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:walking");
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(button("Use pose").disabled).toBe(true);
    await markImageLoaded();
    expect(button("Use pose").disabled).toBe(false);
    expect(onPick).not.toHaveBeenCalled();
    await click(button("Use pose"));
    expect(onPick).toHaveBeenCalledExactlyOnceWith(walking, expect.objectContaining({ type: "image/png" }));
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith("blob:walking");
    expect(document.activeElement).toBe(trigger());
  });

  it("clears the last successful preview while the next preset loads and revokes the URL on replacement and unmount", async () => {
    const second = deferred<Response>();
    vi.spyOn(URL, "createObjectURL").mockReturnValueOnce("blob:standing").mockReturnValueOnce("blob:walking");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(json(presets)).mockResolvedValueOnce(json(standing)).mockResolvedValueOnce(png())
      .mockReturnValueOnce(second.promise).mockResolvedValueOnce(png()));
    await open();
    await click(radio(0));
    await markImageLoaded();
    expect(button("Use pose").disabled).toBe(false);
    await click(radio(1));
    expect(host.querySelector("img")).toBeNull();
    expect(button("Use pose").disabled).toBe(true);
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith("blob:standing");
    await act(async () => second.resolve(json(walking)));
    expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:walking");
    await act(async () => root.render(null));
    expect(revokeUrl.mock.calls).toEqual([["blob:standing"], ["blob:walking"]]);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("retries the same preset after pose_busy and withholds confirmation until a preview is displayed", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:standing");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const fetch = vi.fn()
      .mockResolvedValueOnce(json(presets)).mockResolvedValueOnce(json(standing))
      .mockResolvedValueOnce(json({ error: "pose_busy", detail: "Service busy" }, 503))
      .mockResolvedValueOnce(json(standing)).mockResolvedValueOnce(png());
    vi.stubGlobal("fetch", fetch);
    await open();
    await click(radio(0));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("The pose renderer is busy");
    expect(host.querySelector("img")).toBeNull();
    expect(button("Use pose").disabled).toBe(true);
    await click(button("Retry"));
    expect(document.activeElement).toBe(radio(0));
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith("/standing"))).toHaveLength(2);
    await markImageLoaded();
    expect(button("Use pose").disabled).toBe(false);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("shows a missing preset as a 404 refusal and never asks for its PNG", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json(presets))
      .mockResolvedValueOnce(json({ error: "pose_missing", detail: "No such preset" }, 404));
    vi.stubGlobal("fetch", fetch);
    await open();
    await click(radio(0));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("This pose preset is missing");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(button("Use pose").disabled).toBe(true);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("explains a missing service route and returns an empty list after retry", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("missing route", { status: 404 }))
      .mockResolvedValueOnce(json([])));
    await open();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("The pose service is unavailable");
    await click(button("Retry"));
    expect(host.querySelector('[role="status"]')?.textContent).toContain("No pose presets are available");
    expect(button("Use pose")).toBeUndefined();
    expect(onPick).not.toHaveBeenCalled();
  });
});
