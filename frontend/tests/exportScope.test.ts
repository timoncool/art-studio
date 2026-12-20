import { afterEach, expect, it, vi } from "vitest";
import { exportWorkIds } from "../src/components/library/exportScope";
import { useFeed } from "../src/components/create/feedStore";
import { useLibraryTrash } from "../src/components/library/librarySearch";

const row = (n: number, folder?: string) => ({ n, id: "w" + n, folder, disliked: false });
const page = (works: ReturnType<typeof row>[], next: number | null = null) =>
  new Response(JSON.stringify({ works, next }), { status: 200 });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useFeed.setState({ hidden: [] });
  useLibraryTrash.setState({ hidden: [] });
});

it("walks every page of /works, including empty folder matches, without reading individual files", async () => {
  const requests: URL[] = [];
  const folder = "Ночной лес";
  useFeed.setState({ hidden: ["w6"] });
  useLibraryTrash.setState({ hidden: ["w7"] });
  vi.stubGlobal("fetch", async (path: string) => {
    const url = new URL(path, "http://test.invalid");
    requests.push(url);
    expect(url.pathname).toBe("/works");
    const q = url.searchParams;
    expect(q.get("q")).toBe("лиса | волк");
    expect(q.get("syntax")).toBe("expression");
    expect(q.get("disliked")).toBe("0");
    expect(q.get("limit")).toBe("200");
    expect(q.has("project")).toBe(false);
    switch (q.get("before")) {
      case null: return page([row(10, folder), row(9, folder), row(8, "лес")], 8);
      case "8": {
        useLibraryTrash.setState({ hidden: ["w10"] });
        return page([row(7, folder), row(6, folder), { ...row(5, folder), disliked: true }], 5);
      }
      case "5": {
        useLibraryTrash.setState({ hidden: [] });
        return page([{ ...row(4, folder), id: "w9" }, row(3), row(2, folder)]);
      }
      default: throw new Error("invalid cursor");
    }
  });
  expect(await exportWorkIds({ period: "all", query: " лиса | волк ", folder })).toEqual(["w9", "w2"]);
  expect(requests).toHaveLength(3);
});

it("does not stop after a full page or a thousand works; distinguishes unfiled from all", async () => {
  vi.stubGlobal("fetch", async (path: string) => {
    const n = Number(new URL(path, "http://test.invalid").searchParams.get("before") ?? 1002) - 1;
    return page(Array.from({ length: Math.min(200, n) }, (_, i) => row(n - i, n === i + 1 ? undefined : "X")),
      n > 200 ? n - 199 : null);
  });
  expect(await exportWorkIds({ period: "all" })).toHaveLength(1001);
  expect(await exportWorkIds({ period: "all", folder: "" })).toEqual(["w1"]);
});

it.each([["today", 1], ["week", 7], ["month", 30]] as const)(
  "bounds %s by local midnights, inclusive of today", async (period, days) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 2, 30, 10, 40));
    const request = vi.fn(async (path: string) => {
      const params = new URL(path, "http://test.invalid").searchParams;
      expect(Number(params.get("since"))).toBe(new Date(2026, 2, 31 - days).getTime() / 1000);
      expect(Number(params.get("until"))).toBe(new Date(2026, 2, 31).getTime() / 1000 - 1);
      return page([]);
    });
    vi.stubGlobal("fetch", request);
    expect(await exportWorkIds({ period })).toEqual([]);
    expect(request).toHaveBeenCalledTimes(1);
  },
);

it("intersects explicit calendar bounds with Library tokens and rejects invalid ranges before fetching", async () => {
  const request = vi.fn(async (path: string) => {
    const q = new URL(path, "http://test.invalid").searchParams;
    expect(Number(q.get("since"))).toBe(new Date(2024, 1, 29).getTime() / 1000);
    expect(Number(q.get("until"))).toBe(new Date(2024, 2, 1).getTime() / 1000 - 1);
    return page([]);
  });
  vi.stubGlobal("fetch", request);
  const scope = { period: "custom", from: "2024-02-01", to: "2024-02-29" } as const;
  await exportWorkIds({ ...scope, query: "from:2024-02-29" });
  expect(await exportWorkIds({ ...scope, query: "from:2024-03-01" })).toEqual([]);
  await expect(exportWorkIds({ ...scope, to: "2024-02-30" })).rejects.toThrow("date");
  await expect(exportWorkIds({ ...scope, to: "2024-01-01" })).rejects.toThrow("range");
  await expect(exportWorkIds({ ...scope, from: "" })).rejects.toThrow("date");
  expect(request).toHaveBeenCalledTimes(1);
});

it("rejects incomplete selections on malformed cursor, second-page failure and cancellation", async () => {
  const abort = new AbortController();
  const request = vi.fn()
    .mockResolvedValueOnce(page([row(2)], 3))
    .mockResolvedValueOnce(page([row(2)], 2))
    .mockResolvedValueOnce(new Response("offline", { status: 503 }))
    .mockImplementationOnce(async (_path: string, init: RequestInit) => {
      expect(init.signal).toBe(abort.signal);
      abort.abort();
      return page([row(2)], 2);
    });
  vi.stubGlobal("fetch", request);
  await expect(exportWorkIds({ period: "all" })).rejects.toMatchObject({ code: "works_invalid_cursor" });
  await expect(exportWorkIds({ period: "all" })).rejects.toMatchObject({ status: 503 });
  await expect(exportWorkIds({ period: "all" }, abort.signal)).rejects.toMatchObject({ name: "AbortError" });
  await expect(exportWorkIds({ period: "all" }, abort.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(request).toHaveBeenCalledTimes(4);
});
