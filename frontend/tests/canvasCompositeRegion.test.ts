import { afterEach, describe, expect, it, vi } from "vitest";
import { WINDOW_ID } from "../src/lib/api";
import { regionApi, type RegionRun } from "../src/components/canvas/region/regionApi";

const size = { width: 4, height: 3 };
const mask = new Blob(["selection mask"], { type: "image/png" });
const composite = new Blob(["canvas pixels"], { type: "image/png" });
const run: RegionRun = {
  kind: "region", source_work: "original", pid: "project", operation: "remove",
  options: { model: "fixture", prompt: "erase", strength: 0.7 }, point: [1, 2],
  area: { expansion: 4, blend: 8, softness: 1, context: "selection_bounds", each_area: false },
  mask, size, bounds: { x: 1, y: 2, width: 1, height: 1 },
};
const edit = {
  source_work: run.source_work, pid: run.pid, operation: run.operation, options: run.options, point: run.point,
  area: run.area, mask_input: "mask-id",
};
const signal = () => new AbortController().signal;
const upload = (id: string, geometry = size) => Response.json({ id, ...geometry });
const ticket = () => Response.json({ job_id: "job" }, { status: 202 });
const pending = () => {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
};

afterEach(() => vi.unstubAllGlobals());

describe("Canvas composite region transport", () => {
  it("uploads distinct mask and composite inputs and retains the original library lineage", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(upload("mask-id")).mockResolvedValueOnce(upload("composite-id"))
      .mockResolvedValueOnce(ticket());
    vi.stubGlobal("fetch", fetch);
    await expect(regionApi.launch({ ...run, composite }, signal())).resolves.toEqual({ jobs: ["job"], task: null });
    expect(fetch.mock.calls.map(([url]) => new URL(String(url), "http://localhost").pathname))
      .toEqual(["/inputs", "/inputs", "/region/edit"]);
    expect(fetch.mock.calls[0][1]).toMatchObject({ body: mask, method: "POST" });
    expect(fetch.mock.calls[1][1]).toMatchObject({ body: composite, method: "POST" });
    expect(fetch.mock.calls[0][1].body).toBe(mask);
    expect(fetch.mock.calls[1][1].body).toBe(composite);
    const request = fetch.mock.calls[2][1];
    expect(request.method).toBe("POST");
    expect(request.headers.get("x-art-window")).toBe(WINDOW_ID);
    expect(JSON.parse(request.body)).toEqual({ ...edit, source_input: "composite-id" });
  });

  it("keeps the legacy edit body and performs only the selection upload", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(upload("mask-id")).mockResolvedValueOnce(ticket());
    vi.stubGlobal("fetch", fetch);
    await expect(regionApi.launch(run, signal())).resolves.toEqual({ jobs: ["job"], task: null });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][1].body).toBe(mask);
    expect(String(fetch.mock.calls[1][0])).toMatch(/\/region\/edit$/);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual(edit);
  });

  it.each([
    ["mask", 1],
    ["composite", 2],
  ] as const)("propagates a %s upload refusal without an edit POST", async (_input, count) => {
    const fetch = vi.fn();
    if (count === 2) fetch.mockResolvedValueOnce(upload("mask-id"));
    fetch.mockResolvedValueOnce(Response.json({ error: "input_unavailable", detail: "fixture" }, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    await expect(regionApi.launch({ ...run, composite }, signal())).rejects.toMatchObject({ code: "input_unavailable" });
    expect(fetch).toHaveBeenCalledTimes(count);
    expect(fetch.mock.calls.every(([url]) => String(url).endsWith("/inputs"))).toBe(true);
  });

  it.each([
    ["mask", 1],
    ["composite", 2],
  ] as const)("refuses a %s receipt with dimensions different from the run", async (_input, count) => {
    const fetch = vi.fn();
    if (count === 2) fetch.mockResolvedValueOnce(upload("mask-id"));
    fetch.mockResolvedValueOnce(upload("wrong-size", { width: 3, height: 3 }));
    vi.stubGlobal("fetch", fetch);
    await expect(regionApi.launch({ ...run, composite }, signal())).rejects.toMatchObject({ code: "region_size_mismatch" });
    expect(fetch).toHaveBeenCalledTimes(count);
  });

  it("does not silently omit source_input after a malformed composite receipt", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(upload("mask-id")).mockResolvedValueOnce(Response.json(size));
    vi.stubGlobal("fetch", fetch);
    await expect(regionApi.launch({ ...run, composite }, signal())).rejects.toMatchObject({ code: "result_invalid" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("makes no request if the caller is already aborted", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    controller.abort();
    await expect(regionApi.launch({ ...run, composite }, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["mask", 1],
    ["composite", 2],
  ] as const)("stops at the %s upload boundary when aborted", async (input, count) => {
    const controller = new AbortController();
    const response = pending();
    const fetch = vi.fn();
    if (count === 2) fetch.mockResolvedValueOnce(upload("mask-id"));
    fetch.mockReturnValueOnce(response.promise);
    vi.stubGlobal("fetch", fetch);
    const work = regionApi.launch({ ...run, composite }, controller.signal);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(count));
    controller.abort();
    response.resolve(upload(`${input}-id`));
    await expect(work).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).toHaveBeenCalledTimes(count);
    expect(fetch.mock.calls.every(([url]) => String(url).endsWith("/inputs"))).toBe(true);
  });

  it("still returns the job ID when cancellation arrives after submission", async () => {
    const controller = new AbortController();
    const response = pending();
    const fetch = vi.fn().mockResolvedValueOnce(upload("mask-id")).mockResolvedValueOnce(upload("composite-id"))
      .mockReturnValueOnce(response.promise);
    vi.stubGlobal("fetch", fetch);
    const work = regionApi.launch({ ...run, composite }, controller.signal);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    controller.abort();
    response.resolve(ticket());
    await expect(work).resolves.toEqual({ jobs: ["job"], task: null });
    expect(fetch.mock.calls[2][1].signal).toBeUndefined();
  });
});
