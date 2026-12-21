import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GettingStarted from "../src/components/shell/GettingStarted";
import type { FirstRunReport } from "../src/lib/api";

const { firstRun, firstRunStart, setupStatus, works } = vi.hoisted(() => ({
  firstRun: vi.fn<() => Promise<FirstRunReport>>(),
  firstRunStart: vi.fn(),
  setupStatus: vi.fn(),
  works: vi.fn(),
}));

vi.mock("../src/lib/api", () => ({ api: { firstRun, firstRunStart, setupStatus }, SELECTION_CHANGED: "selection-changed" }));
let result: string | undefined;
vi.mock("../src/components/create/createStore", () => ({
  useCreate: (select: (state: unknown) => unknown) =>
    select({ tasks: [{ units: [{ status: result ? "done" : "running", work: result }] }] }),
}));
vi.mock("../src/lib/art", () => ({ art: { works } }));
vi.mock("../src/lib/example", () => ({ startExample: vi.fn() }));
vi.mock("../src/store", () => ({ useStore: () => vi.fn() }));
vi.mock("../src/lib/setupText", () => ({ useDownloadErrorText: () => vi.fn() }));
vi.mock("../src/lib/format", () => ({ fmtBytes: (bytes: number) => `${bytes / 1000} kB` }));
vi.mock("../src/lib/consents", () => ({
  useConsent: () => ({ given: false, loading: false }),
  setConsent: vi.fn(),
}));

let downloadLabel: string;
vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => {
      switch (key) {
        case "strip.download": return downloadLabel;
        case "strip.unread": return `Setup could not be read: ${values?.error}`;
        case "firstRun.total": return `Total: ${values?.size}`;
        case "firstRun.free": return `Free on disk: ${values?.free}`;
        case "downloads.noSpace": return `Not enough space: needs ${values?.need}, ${values?.free} free`;
        case "downloads.freeUnknown": return "Free space unknown";
        default: return key;
      }
    },
  }),
}));

const minimum: NonNullable<FirstRunReport["minimum"]> = {
  set: "minimum", family: "local-model", name: "Local model", quant: "q4", fit: "works",
  builds: [{ id: "engine", name: "Engine", installed: false, bytes: 1000 }],
  files: [{ id: "model", name: "Model", role: "weights", presence: "missing", required: true, bytes: 2000 }],
  missing_bytes: 3000, gated: false, models_ready: false,
  picture_family: "local-model", picture_name: "Local model",
};
const report: FirstRunReport = {
  passed: true, how: "look_around", low_memory: false, mode: "local", verdict: "ready",
  gpu: { name: null, vram_bytes: 0 }, ram_bytes: 0, reason: "", exits: [],
  recommended_set: null, free_bytes: 8000, minimum, sets: [],
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  result = undefined;
  downloadLabel = "Download";
  firstRun.mockResolvedValue(report);
  firstRunStart.mockResolvedValue(undefined);
  setupStatus.mockResolvedValue({ active: null });
  works.mockResolvedValue({ works: [] });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function button(label: string) {
  const match = [...host.querySelectorAll("button")].find((candidate) => candidate.textContent === label);
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

async function renderStrip() {
  await act(async () => root.render(<GettingStarted />));
}

describe("first run strip download plan", () => {
  it.each([
    ["Download", 8000, "Free on disk: 8 kB"],
    ["Installer les composants nécessaires à la création hors ligne", null, "Free space unknown"],
  ] as const)("shows the plan before activating %s", async (label, free, capacityText) => {
    downloadLabel = label;
    firstRun.mockResolvedValue({ ...report, free_bytes: free });
    await renderStrip();

    expect(host.textContent).toContain("Total: 3 kB");
    expect(host.textContent).toContain(capacityText);
    expect(firstRunStart).not.toHaveBeenCalled();

    await act(async () => button(label).click());
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(firstRunStart).not.toHaveBeenCalled();
    await act(async () => button("setup.downloadOne").click());
    expect(firstRunStart).toHaveBeenCalledOnce();
  });

  it("explains insufficient capacity inline without blocking access to the explanation dialog", async () => {
    firstRun.mockResolvedValue({ ...report, free_bytes: 0 });
    await renderStrip();
    expect(host.textContent).toContain("Not enough space: needs 3 kB, 0 kB free");
    expect(button(downloadLabel).disabled).toBe(false);
    await act(async () => button(downloadLabel).click());
    expect(button("setup.downloadOne").disabled).toBe(true);
    await act(async () => button("common.cancel").click());
    expect(button(downloadLabel).disabled).toBe(false);
    expect(firstRunStart).not.toHaveBeenCalled();
  });

  it("offers no early action while reading the plan or when the read fails", async () => {
    let rejectPlan!: (error: Error) => void;
    const pending = new Promise<FirstRunReport>((_resolve, reject) => { rejectPlan = reject; });
    firstRun.mockReturnValue(pending);
    await renderStrip();
    expect(host.querySelector("button")).toBeNull();

    await act(async () => rejectPlan(new Error("read failed")));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("read failed");
    expect(host.querySelector("button")).toBeNull();
    expect(firstRunStart).not.toHaveBeenCalled();
  });

  it("shows active transfer without presenting a new download plan", async () => {
    setupStatus.mockResolvedValue({ active: { status: "downloading" } });
    await renderStrip();
    expect(button("strip.downloading").disabled).toBe(true);
    expect(host.textContent).not.toContain("Total:");
    expect(firstRunStart).not.toHaveBeenCalled();
  });

  it("hides on first completion without waiting for the idle timer or a settings change", async () => {
    await renderStrip();
    expect(host.querySelector('[role="region"]')).not.toBeNull();
    result = "first-work";
    works.mockResolvedValue({ works: [{ id: result }] });
    await renderStrip();
    expect(host.querySelector('[role="region"]')).toBeNull();
  });

  it("only offers the example when setup is ready, and hides the strip once a work exists", async () => {
    firstRun.mockResolvedValue({
      ...report,
      minimum: { ...minimum, builds: [{ ...minimum.builds[0], installed: true }], models_ready: true, missing_bytes: 0 },
    });
    await renderStrip();
    expect(button("strip.example").disabled).toBe(false);
    expect(host.textContent).not.toContain("Total:");

    works.mockResolvedValue({ works: [{}] });
    await act(async () => window.dispatchEvent(new Event("selection-changed")));
    expect(host.querySelector('[role="region"]')).toBeNull();
    expect(firstRunStart).not.toHaveBeenCalled();
  });
});
