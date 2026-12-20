import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "../src/lib/i18n";
import LibraryExport from "../src/components/library/LibraryExport";
import { exportWorkIds } from "../src/components/library/exportScope";

const mocks = vi.hoisted(() => {
  const tx = { progress: vi.fn(), finish: vi.fn(), fail: vi.fn(), cancel: vi.fn() };
  return { tx, startTransfer: vi.fn(() => tx), convert: vi.fn() };
});
vi.mock("../src/lib/transfers", () => ({ startTransfer: mocks.startTransfer }));
vi.mock("../src/lib/art", () => ({
  art: {
    workFolders: async () => ({ folders: ["forest", "sea"] }),
    fileUrl: (id: string) => "/works/" + id + "/display",
    convertWork: mocks.convert,
  },
}));
vi.mock("../src/components/library/exportScope", () => ({ exportWorkIds: vi.fn() }));

let host: HTMLDivElement;
let root: Root;
const close = vi.fn();
const read = vi.mocked(exportWorkIds);
const button = (text: string) => Array.from(host.querySelectorAll("button")).find(one => one.textContent === text)!;
const zip = () => button(i18n.t("media.zip"));
const ready = async () => act(async () => {
  await vi.waitFor(() => expect(read).toHaveBeenCalled());
});
function change(control: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = control instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(control, value);
    control.dispatchEvent(new Event(control instanceof HTMLInputElement ? "input" : "change", { bubbles: true }));
  });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.removeItem("art.export.format");
  read.mockResolvedValue(["one", "two"]);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<LibraryExport onClose={close} />));
  await ready();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("starts without selection, mixes filters and prevents a stale or empty scope from exporting", async () => {
  expect(host.querySelector("dialog")).toBeNull();
  expect(read.mock.calls[0][0].period).toBe("today");
  expect(zip().disabled).toBe(false);
  expect(host.textContent).not.toContain(i18n.t("media.convert"));
  act(() => button(i18n.t("create.search.when.week")).click());
  expect(zip().disabled).toBe(true);
  const folders = host.querySelector("select")!;
  read.mockClear().mockResolvedValue([]);
  change(folders, "=forest");
  change(host.querySelector<HTMLInputElement>('[type="search"]')!, "trees");
  await ready();
  expect(read.mock.calls.at(-1)?.[0]).toMatchObject({ period: "week", query: "trees", folder: "forest" });
  expect(zip().disabled).toBe(true);
  expect(host.textContent).toContain(i18n.t("libraryExport.empty"));
  read.mockClear();
  change(folders, "=");
  await ready();
  expect(read.mock.calls.at(-1)?.[0].folder).toBe("");
  read.mockClear();
  act(() => button(i18n.t("libraryExport.all")).click());
  await ready();
  expect(read.mock.calls.at(-1)?.[0].period).toBe("all");
  expect(read.mock.calls.at(-1)?.[0].folder).toBeUndefined();
  expect(read.mock.calls.at(-1)?.[0].query).toBeUndefined();
});

it("validates inclusive dates before calling the service", () => {
  act(() => button(i18n.t("libraryExport.custom")).click());
  const dates = host.querySelectorAll<HTMLInputElement>('input[type="date"]');
  change(dates[0], "2026-03-02");
  change(dates[1], "2026-03-01");
  expect(host.textContent).toContain(i18n.t("libraryExport.range"));
  expect(zip().disabled).toBe(true);
  expect(mocks.startTransfer).not.toHaveBeenCalled();
});

it("keeps writing after the panel closes and reports actual per-file progress", async () => {
  const stream = { write: vi.fn(), close: vi.fn(), abort: vi.fn() };
  vi.stubGlobal("showSaveFilePicker", async () => ({ createWritable: async () => stream }));
  const fetcher = vi.fn<(path: string) => Promise<Response>>(async () =>
    new Response(Uint8Array.of(1, 2), { headers: { "content-type": "image/jpeg" } }));
  vi.stubGlobal("fetch", fetcher);
  change(host.querySelector("fieldset select")!, "jpg");
  change(host.querySelector<HTMLInputElement>('input[type="range"]')!, "83");
  close.mockImplementationOnce(() => root.render(null));
  await act(async () => { zip().click(); await vi.waitFor(() => expect(close).toHaveBeenCalledOnce()); });
  await vi.waitFor(() => expect(mocks.tx.finish).toHaveBeenCalledOnce());
  expect(host.childElementCount).toBe(0);
  expect(mocks.startTransfer).toHaveBeenCalledWith(expect.objectContaining({ kind: "export", total: 2 }));
  expect(fetcher.mock.calls[0][0]).toContain("format=jpg&quality=83&with_params=false");
  expect(mocks.tx.progress.mock.calls).toEqual([[1], [2]]);
  expect(stream.close).toHaveBeenCalledOnce();
  expect(mocks.convert).not.toHaveBeenCalled();
});

it("reports a cancelled native picker without requesting any image", async () => {
  vi.stubGlobal("showSaveFilePicker", async () => { throw new DOMException("", "AbortError"); });
  vi.stubGlobal("fetch", vi.fn());
  await act(async () => zip().click());
  expect(mocks.tx.cancel).toHaveBeenCalledOnce();
  expect(mocks.tx.fail).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
