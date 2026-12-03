import { act, createElement, StrictMode, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LibraryDuplicateMaintenance from "../src/components/library/LibraryDuplicateMaintenance";

type Props = ComponentProps<typeof LibraryDuplicateMaintenance>;
type Page = Awaited<ReturnType<Props["backfill"]>>;

const labels: Props["labels"] = {
  pending: ({ remaining, has_more }) => `Pending ${remaining}${has_more ? "+" : ""}`,
  result: ({ examined, updated, skipped }) => `Examined ${examined}, updated ${updated}, skipped ${skipped}`,
  loading: "Checking index", readinessFailed: "Could not check index", retryReadiness: "Check again",
  run: "Update index", disclosure: "Read the pixels of up to 32 library images",
  confirm: "Run one page", decline: "Decline", running: "Updating index",
  runFailed: "Could not update index", retryRun: "Retry page", continue: "Continue",
};
const readiness = vi.fn<Props["readiness"]>();
const backfill = vi.fn<Props["backfill"]>();
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  readiness.mockReset().mockResolvedValue({ remaining: 32, has_more: true });
  backfill.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (project: string | null) => act(async () => root.render(createElement(StrictMode, null,
  createElement(LibraryDuplicateMaintenance, { project, readiness, backfill, labels }),
)));
const button = (text: string) => [...host.querySelectorAll("button")].find((button) => button.textContent === text);
const click = (text: string) => act(async () => {
  expect(button(text)).toBeDefined();
  button(text)!.click();
});

function deferredPage() {
  let resolve!: (page: Page) => void;
  const promise = new Promise<Page>((finish) => { resolve = finish; });
  return { promise, resolve };
}

describe("Library duplicate maintenance", () => {
  it("discloses one bounded run and waits for a second click to continue", async () => {
    readiness.mockResolvedValueOnce({ remaining: 32, has_more: true })
      .mockResolvedValueOnce({ remaining: 1, has_more: false })
      .mockResolvedValueOnce({ remaining: 0, has_more: false });
    backfill.mockResolvedValueOnce({ examined: 32, updated: 31, skipped: 1, next: "opaque" })
      .mockResolvedValueOnce({ examined: 1, updated: 1, skipped: 0, next: null });

    await render("forest");
    expect(host.textContent).toContain("Pending 32+");
    expect(readiness).toHaveBeenCalledExactlyOnceWith({ project: "forest", limit: 32 }, expect.any(AbortSignal));
    expect(backfill).not.toHaveBeenCalled();
    await click("Update index");
    expect(host.textContent).toContain(labels.disclosure);
    expect(backfill).not.toHaveBeenCalled();

    await click("Run one page");
    expect(backfill).toHaveBeenCalledExactlyOnceWith({ project: "forest", limit: 32, after: null }, expect.any(AbortSignal));
    expect(host.textContent).toContain("Examined 32, updated 31, skipped 1");
    expect(host.textContent).toContain("Pending 1");
    expect(button("Continue")).toBeDefined();

    await click("Continue");
    expect(backfill).toHaveBeenNthCalledWith(2, { project: "forest", limit: 32, after: "opaque" }, expect.any(AbortSignal));
    expect(host.textContent).toContain("Pending 0");
    expect(button("Continue")).toBeUndefined();
  });

  it("lets a user decline without touching the index", async () => {
    await render(null);
    await click("Update index");
    expect(document.activeElement).toBe(button("Decline"));
    await click("Decline");
    expect(backfill).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button("Update index"));
    expect(host.textContent).not.toContain(labels.disclosure);
  });

  it("aborts on project change and ignores a late response from the former project", async () => {
    const first = deferredPage();
    backfill.mockReturnValueOnce(first.promise);
    await render("old");
    await click("Update index");
    await click("Run one page");
    expect(host.textContent).toContain(labels.running);
    const oldSignal = backfill.mock.calls[0][1];

    await render("new");
    expect(oldSignal.aborted).toBe(true);
    await act(async () => first.resolve({ examined: 5, updated: 5, skipped: 0, next: "old cursor" }));
    expect(host.textContent).not.toContain("Examined 5");
    expect(button("Continue")).toBeUndefined();
    expect(backfill).toHaveBeenCalledTimes(1);

    backfill.mockResolvedValueOnce({ examined: 1, updated: 1, skipped: 0, next: null });
    await click("Update index");
    await click("Run one page");
    expect(backfill).toHaveBeenNthCalledWith(2, { project: "new", limit: 32, after: null }, expect.any(AbortSignal));
  });
});
