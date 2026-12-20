import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import DownloadsMark from "../src/components/models/DownloadsMark";
import { useAssets } from "../src/components/models/assetsStore";
import { useModelInstall } from "../src/components/create/useModelInstall";
import { startTransfer, useTransfers } from "../src/lib/transfers";
import { api, type DownloadJob, type SetupStatus } from "../src/lib/api";
import * as notices from "../src/lib/notices";
import i18n from "../src/lib/i18n";

vi.hoisted(() => vi.stubGlobal("fetch", vi.fn(async () => Response.json({ active: null }))));
vi.mock("../src/components/library/exportScope", () => ({ exportWorkIds: async () => ["1"] }));
const downloads = () => document.querySelector<HTMLButtonElement>("[data-downloads-mark]")!;
const exporter = () => document.querySelector<HTMLButtonElement>("[data-export-mark]")!;
const panel = () => document.querySelector<HTMLElement>("#transfers")!;
const click = (el: HTMLElement) => act(async () => { el.click(); });
let host: HTMLElement;
let root: Root;
let latest: DownloadJob | null;
const job = (id: string, status: DownloadJob["status"]): DownloadJob => ({
  id, ids: ["p-h3-weights"], status, phase: "download", total: 80, downloaded: status === "completed" ? 80 : 20,
  speedBps: 0, waitingS: 0, parts: [], startedAt: 1, updatedAt: 2,
});

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ folders: [] })));
  localStorage.removeItem("art.export.format");
  latest = null;
  vi.spyOn(api, "setupStatus").mockImplementation(async () => ({
    active: latest, components: [{ id: "p-h3-weights", name: "P-H3-Image" }], freeBytes: null,
  } as SetupStatus));
  useTransfers.setState({ rows: [], downloadsOpen: false, exportRequested: false });
  useAssets.setState({ job: null, finished: [], waiting: [], cancelled: [] });
  await i18n.changeLanguage("en");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<DownloadsMark />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.removeItem("art.window.transfers");
  localStorage.removeItem("art.window.library-export");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("closes only the top non-modal tool with Escape and returns focus to its trigger", async () => {
  const escape = () => act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape" }));
  });
  await click(downloads());
  await click(exporter());
  escape();
  expect(document.getElementById("library-export")).toBeNull();
  expect(document.activeElement).toBe(exporter());
  expect(panel()).not.toBeNull();
  escape();
  expect(panel()).toBeNull();
  expect(document.activeElement).toBe(downloads());
});

it("opens independent windows, moves the downloads window, folds and restores its position without closing export", async () => {
  expect(panel()).toBeNull();
  await click(downloads());
  expect(panel().textContent).toContain(i18n.t("transfers.empty"));
  await click(exporter());
  const exp = document.getElementById("library-export")!;
  expect(exp.getAttribute("role")).toBe("dialog");
  const original = exp.style.left;
  const left = parseFloat(panel().style.left);
  const grip = panel().querySelector<HTMLButtonElement>(".utility-grip")!;
  act(() => { grip.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 10, clientY: 10, button: 0 })); });
  act(() => { window.dispatchEvent(new PointerEvent("pointermove", { clientX: 90, clientY: 40 })); });
  act(() => { window.dispatchEvent(new PointerEvent("pointerup")); });
  expect(parseFloat(panel().style.left)).toBeGreaterThan(left);
  const dragged = parseFloat(panel().style.left);
  act(() => { grip.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" })); });
  expect(parseFloat(panel().style.left)).toBe(dragged + 12);
  expect(exp.style.left).toBe(original);
  await click(downloads());
  expect(panel()).toBeNull();
  expect(exp.isConnected).toBe(true);
  await click(downloads());
  expect(parseFloat(panel().style.left)).toBe(dragged + 12);
  await click(exp.querySelector<HTMLButtonElement>(".utility-head .md-icon")!);
  expect(exp.isConnected).toBe(false);
  expect(document.activeElement).toBe(exporter());
  expect(downloads().getAttribute("aria-expanded")).toBe("true");
});

it("hands the real exporter off to downloads and completes after its own window closes", async () => {
  const stream = { write: vi.fn(), close: vi.fn(), abort: vi.fn(async () => {}) };
  vi.stubGlobal("showSaveFilePicker", async () => ({ createWritable: async () => stream }));
  await click(downloads());
  await click(exporter());
  const zip = () => [...document.querySelectorAll<HTMLButtonElement>("#library-export button")]
    .find(el => el.textContent === i18n.t("media.zip"));
  await vi.waitFor(() => expect(zip()?.disabled).toBe(false));
  let release!: (response: Response) => void;
  const response = new Promise<Response>(resolve => { release = resolve; });
  vi.stubGlobal("fetch", vi.fn(() => response));
  await click(zip()!);
  expect(document.getElementById("library-export")).toBeNull();
  expect(panel().querySelector("progress")?.value).toBe(0);
  expect(useTransfers.getState().rows).toMatchObject([{ kind: "export", status: "running" }]);
  await act(async () => {
    release(new Response(Uint8Array.of(1, 2), { headers: { "content-type": "image/webp" } }));
    await vi.waitFor(() => expect(stream.close).toHaveBeenCalledOnce());
  });
  expect(panel().textContent).toContain(i18n.t("transfers.exported"));
  expect(useTransfers.getState().rows).toMatchObject([{ kind: "export", status: "done", done: 1 }]);
});

it("tracks progress while folded, separates images and export, and clears only completed transfers", async () => {
  const begin = () => startTransfer({ kind: "export", name: "archive.zip", total: 4 });
  let file!: ReturnType<typeof begin>;
  act(() => { file = begin(); file.progress(2); });
  expect(downloads().textContent).toContain("50%");
  await click(downloads());
  expect(panel().querySelector("progress")!.value).toBe(2);
  await click(downloads());
  act(() => {
    file.finish();
    startTransfer({ kind: "image", name: "one.png", total: 1 }).finish();
    startTransfer({ kind: "image", name: "lost.png", total: 1 }).fail("write failed");
    startTransfer({ kind: "image", name: "next.png", total: 1 });
  });
  expect(downloads().dataset.downloadsMark).toBe("attention");
  await click(downloads());
  expect(panel().textContent).toContain(i18n.t("transfers.sent"));
  expect(panel().textContent).toContain(i18n.t("transfers.exported"));
  expect(panel().textContent).toContain("write failed");
  await click(panel().querySelector<HTMLButtonElement>(".md-bar-sum button")!);
  expect(useTransfers.getState().rows.map(row => row.name)).toEqual(["next.png", "lost.png"]);
});

it("recovers the last completed multi-part setup at startup once, without replaying a notification", async () => {
  const noticesInHeader = vi.spyOn(notices, "notify");
  await act(async () => root.render(null));
  latest = { ...job("prior", "completed"), ids: ["p-h3-weights", "p-h3-encoder", "p-h3-decoder"] };
  const existing = await api.setupStatus();
  vi.mocked(api.setupStatus).mockResolvedValue({ ...existing, components: [
    { ...existing.components[0], installed: true, name: "P-H3-Image Q8_0" },
    { ...existing.components[0], installed: true, id: "p-h3-encoder", name: "P-H3 encoder" },
    { ...existing.components[0], installed: true, id: "p-h3-decoder", name: "P-H3 decoder" },
  ] });
  useAssets.setState({ job: latest });
  await act(async () => root.render(<DownloadsMark />));
  await click(downloads());
  expect(panel().querySelectorAll(".md-bar-row")).toHaveLength(1);
  expect(panel().textContent).toContain("P-H3-Image Q8_0");
  expect(panel().textContent).not.toContain(i18n.t("models.bar.program"));
  expect(panel().textContent).not.toContain(i18n.t("transfers.empty"));
  await click(panel().querySelector<HTMLButtonElement>(".md-bar-row .md-icon")!);
  await click(downloads());
  await click(downloads());
  expect(panel().querySelectorAll(".md-bar-row")).toHaveLength(0);
  expect(panel().textContent).toContain(i18n.t("transfers.empty"));
  expect(noticesInHeader).not.toHaveBeenCalled();
  expect(useAssets.getState().job?.status).toBe("completed");
});

it("follows a generator download while folded and keeps a single named completion even after a new job", async () => {
  function Generator() {
    const install = useModelInstall(() => {});
    return <button id="begin" onClick={() => void install.start(["p-h3-weights"])} />;
  }
  vi.spyOn(api, "setupDownload").mockImplementation(async () => ({ download: latest = job("first", "downloading") }));
  await act(async () => root.render(<><DownloadsMark /><Generator /></>));
  await click(document.getElementById("begin")!);
  expect(downloads().textContent).toContain("25%");
  await click(downloads());
  expect(panel().textContent).toContain("P-H3-Image");
  await click(downloads());
  act(() => {
    useAssets.getState().seen(job("first", "completed"));
    useAssets.getState().seen(job("first", "completed"));
    latest = { ...job("second", "downloading"), label: "Other model" };
    useAssets.getState().seen(latest);
  });
  await click(downloads());
  expect(panel().textContent).toContain("Other model");
  expect(panel().querySelectorAll(".md-bar-row")).toHaveLength(2);
  expect(panel().textContent).toContain("P-H3-Image");
  expect(panel().textContent).toContain(i18n.t("models.done.mark"));
  act(() => {
    latest = { ...job("second", "completed"), label: "Other model" };
    useAssets.getState().seen(latest);
  });
  await click(panel().querySelector<HTMLButtonElement>(".md-bar-sum button")!);
  await click(downloads());
  await click(downloads());
  expect(panel().textContent).toContain(i18n.t("transfers.empty"));
});
