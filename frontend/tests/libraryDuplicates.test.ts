import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LibraryDuplicates from "../src/components/library/LibraryDuplicates";
import type { WorksQuery } from "../src/lib/art";

const labels = {
  heading: "Duplicates", loading: "Finding duplicates", empty: "No duplicates",
  failed: "Could not find duplicates", retry: "Retry", loadMore: "Show more",
  thumbnail: (index: number, count: number) => `Open image ${index} of ${count}`,
};

type Load = React.ComponentProps<typeof LibraryDuplicates>["load"];
type Page = Awaited<ReturnType<Load>>;

const load = vi.fn<Load>();
const onOpen = vi.fn<(id: string) => void>();
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  load.mockReset();
  onOpen.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (query: WorksQuery) => act(async () => root.render(createElement(StrictMode, null,
  createElement(LibraryDuplicates, { query, load, onOpen, labels }),
)));
const thumbnails = () => [...host.querySelectorAll<HTMLButtonElement>(".lb-tile")];
const action = () => host.querySelector<HTMLButtonElement>(".lb-act")!;
const click = (button: HTMLButtonElement) => act(async () => button.click());

function deferred() {
  let resolve!: (page: Page) => void;
  const promise = new Promise<Page>((finish) => { resolve = finish; });
  return { promise, resolve };
}

describe("Library duplicate groups", () => {
  it("opens works by id and appends groups with keyboard focus after a pagination retry", async () => {
    const first = { project: null, digest: "same", work_ids: ["first", "second"] };
    const more = { project: "project", digest: "same", work_ids: ["third", "fourth"] };
    const retry = deferred();
    load.mockResolvedValueOnce({ groups: [first], next_cursor: "opaque" })
      .mockRejectedValueOnce(new Error("disconnected"))
      .mockReturnValueOnce(retry.promise);

    await render({ favorite: true, q: "cat" });
    await render({ q: "cat", favorite: true });
    expect(load).toHaveBeenCalledTimes(1);
    expect(thumbnails()[1].getAttribute("aria-label")).toBe(labels.thumbnail(2, 2));
    expect(thumbnails()[1].querySelector("img")?.getAttribute("src")).toMatch(/\/works\/second\/thumb\?width=192$/);
    await click(thumbnails()[1]);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("second");

    const trigger = action();
    trigger.focus();
    await click(trigger);
    expect(action()).toBe(trigger);
    expect(document.activeElement).toBe(trigger);
    expect(trigger.textContent).toBe(labels.retry);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(labels.failed);
    expect(thumbnails()).toHaveLength(2);

    await click(trigger);
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    await click(trigger);
    expect(load.mock.calls.map(([, cursor]) => cursor)).toEqual([null, "opaque", "opaque"]);

    await act(async () => retry.resolve({ groups: [first, more], next_cursor: null }));
    expect(thumbnails()).toHaveLength(4);
    expect(document.activeElement).toBe(thumbnails()[2]);
    expect(action()).toBeNull();
  });

  it("aborts superseded and unmounted requests, ignoring stale results", async () => {
    const prior = deferred();
    const current = deferred();
    load.mockReturnValueOnce(prior.promise).mockReturnValueOnce(current.promise);
    await render({ project: "old" });
    expect(host.querySelector('[role="status"]')?.textContent).toBe(labels.loading);

    await render({ project: "new" });
    expect(load.mock.calls[0][2].aborted).toBe(true);
    expect(load.mock.calls[1][0]).toEqual({ project: "new" });
    await act(async () => current.resolve({ groups: [], next_cursor: null }));
    await act(async () => prior.resolve({
      groups: [{ project: "old", digest: "old", work_ids: ["stale", "stale2"] }],
      next_cursor: null,
    }));
    expect(host.querySelector('[role="status"]')?.textContent).toBe(labels.empty);
    expect(thumbnails()).toHaveLength(0);

    load.mockReturnValueOnce(deferred().promise);
    await render({ project: "another" });
    await act(async () => root.render(null));
    expect(load.mock.calls[2][2].aborted).toBe(true);
  });

  it("focuses the first retained picture rather than a destructive action after pagination", async () => {
    load.mockResolvedValueOnce({ groups: [{ project: null, digest: "first", work_ids: ["a", "b"] }], next_cursor: "next" })
      .mockResolvedValueOnce({ groups: [{ project: null, digest: "second", work_ids: ["c", "d"] }], next_cursor: null });
    await act(async () => root.render(createElement(LibraryDuplicates, {
      query: {}, load, onOpen, onDelete: vi.fn(), labels: { ...labels, keep: "Will keep", deleteExtras: () => "delete" },
    })));
    action().focus();
    await click(action());
    expect(document.activeElement).toBe(thumbnails()[2]);
    expect(thumbnails()[2].textContent).toBe("Will keep");
  });

  it("retries an initial failure and moves focus to the empty state", async () => {
    load.mockRejectedValueOnce(new Error("disconnected"))
      .mockResolvedValueOnce({ groups: [], next_cursor: null });
    await render({});
    const trigger = action();
    trigger.focus();
    await click(trigger);
    expect(load.mock.calls.map(([, cursor]) => cursor)).toEqual([null, null]);
    const status = host.querySelector('[role="status"]');
    expect(status?.textContent).toBe(labels.empty);
    expect(document.activeElement).toBe(status);
  });

  it("loads one page for two activations in the same tick and leaves the new filter's focus alone", async () => {
    const first = { project: "old", digest: "first", work_ids: ["first", "second"] };
    const next = deferred();
    load.mockResolvedValueOnce({ groups: [first], next_cursor: "opaque" })
      .mockReturnValueOnce(next.promise)
      .mockResolvedValueOnce({
        groups: [{ project: "new", digest: "new", work_ids: ["new", "newer"] }], next_cursor: null,
      });

    await render({ project: "old" });
    const trigger = action();
    trigger.focus();
    await act(async () => {
      trigger.click();
      trigger.click();
    });
    expect(load.mock.calls.map(([, cursor]) => cursor)).toEqual([null, "opaque"]);

    await render({ project: "new" });
    expect(load.mock.calls[1][2].aborted).toBe(true);
    thumbnails()[1].focus();
    await act(async () => next.resolve({
      groups: [{ project: "old", digest: "late", work_ids: ["late", "later"] }], next_cursor: null,
    }));
    expect(thumbnails().map(({ dataset }) => dataset.workId)).toEqual(["new", "newer"]);
    expect(document.activeElement).toBe(thumbnails()[1]);
  });

  it("aborts pagination when opening a work unmounts the groups", async () => {
    const page = deferred();
    load.mockResolvedValueOnce({
      groups: [{ project: null, digest: "first", work_ids: ["first", "second"] }], next_cursor: "opaque",
    }).mockReturnValueOnce(page.promise);
    onOpen.mockImplementation(() => root.render(createElement("button", null, "Viewer")));

    await render({});
    await click(action());
    await click(thumbnails()[0]);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("first");
    expect(load.mock.calls[1][2].aborted).toBe(true);

    const viewerControl = host.querySelector("button")!;
    viewerControl.focus();
    await act(async () => page.resolve({
      groups: [{ project: null, digest: "late", work_ids: ["late", "later"] }], next_cursor: null,
    }));
    expect(thumbnails()).toHaveLength(0);
    expect(document.activeElement).toBe(viewerControl);
  });

  it("reveals a group of 400 in bounded batches with a focusable continuation", async () => {
    const ids = Array.from({ length: 400 }, (_, index) => `work-${index + 1}`);
    load.mockResolvedValueOnce({ groups: [{ project: null, digest: "large", work_ids: ids }], next_cursor: null });

    await render({});
    const batchSize = thumbnails().length;
    expect(batchSize).toBe(12);

    while (thumbnails().length < ids.length) {
      const before = thumbnails().length;
      const continuation = host.querySelector<HTMLButtonElement>("button[aria-controls]")!;
      expect(continuation.textContent).toBe(labels.loadMore);
      expect(continuation.tabIndex).toBe(0);
      expect(document.getElementById(continuation.getAttribute("aria-controls")!)?.contains(thumbnails()[0])).toBe(true);
      continuation.focus();
      await click(continuation);
      expect(thumbnails()).toHaveLength(Math.min(before + batchSize, ids.length));
      expect(document.activeElement).toBe(thumbnails()[before]);
      expect(thumbnails()[before].getAttribute("aria-label")).toBe(labels.thumbnail(before + 1, ids.length));
    }

    expect(host.querySelector("button[aria-controls]")).toBeNull();
    await click(thumbnails().at(-1)!);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("work-400");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("offers deleting every suggested extra copy across groups in one click", async () => {
    load.mockResolvedValueOnce({
      groups: [
        { project: null, digest: "one", work_ids: ["a", "b", "c"] },
        { project: null, digest: "two", work_ids: ["d", "e"] },
      ],
      next_cursor: null,
    });
    const onDelete = vi.fn();
    const withDelete = {
      ...labels, copies: (count: number) => `copies ${count}`, deleteExtras: (count: number) => `delete ${count}`,
      deleteAllExtras: (count: number) => `delete all ${count}`,
    };
    await act(async () => root.render(createElement(StrictMode, null, createElement(LibraryDuplicates, {
      query: {}, load, onOpen, hidden: ["b"], onDelete, labels: withDelete,
    }))));
    const removeAll = [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "delete all 2")!;
    await click(removeAll);
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(["c", "e"]);
  });

  it("blurs all identical thumbnails at the highest rating, and leaves safe groups clear", async () => {
    load.mockResolvedValueOnce({ groups: [
      { project: null, digest: "adult", work_ids: ["a", "b"], detector_level: 2 },
      { project: null, digest: "other", work_ids: ["c", "d"], detector_level: 1 },
    ], next_cursor: null });
    await act(async () => root.render(createElement(LibraryDuplicates, { query: {}, load, onOpen, labels, blurMature: true })));
    expect(thumbnails().map((tile) => tile.dataset.blurred)).toEqual(["true", "true", undefined, undefined]);
  });

  it("preserves every protected picture for both group and bulk cleanup", async () => {
    const group = { project: null, digest: "same", work_ids: ["a", "b", "c"], protected_ids: ["a", "b"] };
    load.mockResolvedValueOnce({ groups: [group], next_cursor: null });
    const onDelete = vi.fn();
    await act(async () => root.render(createElement(LibraryDuplicates, {
      query: {}, load, onOpen, onDelete,
      labels: { ...labels, keep: "Will keep", deleteExtras: () => "delete", deleteAllExtras: () => "all" },
    })));
    expect(thumbnails().map((tile) => tile.textContent)).toEqual(["Will keep", "Will keep", ""]);
    const buttons = [...host.querySelectorAll<HTMLButtonElement>("button.bad")];
    expect(buttons).toHaveLength(2);
    for (const button of buttons) await click(button);
    expect(onDelete.mock.calls).toEqual([[["c"]], [["c"]]]);
  });

  it("hides pending copies and offers deleting the extras while keeping the first", async () => {
    load.mockResolvedValueOnce({ groups: [{ project: null, digest: "same", work_ids: ["keep", "extra1", "extra2"] }], next_cursor: null });
    const onDelete = vi.fn();
    const withDelete = {
      ...labels, copies: (count: number) => `copies ${count}`, deleteExtras: (count: number) => `delete ${count}`,
    };
    await act(async () => root.render(createElement(StrictMode, null, createElement(LibraryDuplicates, {
      query: {}, load, onOpen, hidden: ["extra1"], onDelete, labels: withDelete,
    }))));
    expect(thumbnails().map((tile) => tile.dataset.workId)).toEqual(["keep", "extra2"]);
    const remove = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "delete 1")!;
    await click(remove);
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(["extra2"]);
  });
});
