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
});
