import { act, createElement, StrictMode, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FirstRunAsk from "../src/components/setup/FirstRunAsk";
import GettingStarted from "../src/components/shell/GettingStarted";
import { api, SELECTION_CHANGED, SetupError, type FirstRunReport } from "../src/lib/api";
import { setConsent } from "../src/lib/consents";
import type { ModelTerms } from "../src/lib/families";

vi.mock("../src/components/create/createStore", () => ({
  useCreate: (select: (state: unknown) => unknown) => select({ tasks: [] }),
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../src/lib/consents", () => ({
  useConsent: () => ({ given: true, loading: false }),
  setConsent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../src/lib/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/lib/api")>(),
  api: {
    firstRun: vi.fn(),
    firstRunStart: vi.fn(),
    setupStatus: vi.fn().mockResolvedValue({ active: null }),
  },
}));

vi.mock("../src/lib/art", () => ({
  art: { works: vi.fn().mockResolvedValue({ works: [] }) },
}));

vi.mock("../src/lib/example", () => ({ startExample: vi.fn() }));
vi.mock("../src/store", () => ({
  useStore: (select: (state: { setSection: () => void }) => unknown) => select({ setSection: vi.fn() }),
}));

const modelTerms: ModelTerms = {
  id: "local-model",
  name: "Local model",
  licence: { name: "Example licence", url: "https://example.test/model-license" },
  access: "open",
  original_access: "on_request",
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function show({
  onConfirm = vi.fn(),
  onCancel = vi.fn(),
  ...props
}: Partial<ComponentProps<typeof FirstRunAsk>> = {}) {
  act(() => root.render(createElement(StrictMode, null, createElement(FirstRunAsk, {
    name: "Recommended set", sizeText: "1 KiB", need: 1024, free: 4096, onConfirm, onCancel, ...props,
  }))));
  const dialog = host.querySelector<HTMLElement>('[role="alertdialog"]');
  const confirm = [...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === "setup.downloadOne");
  const cancel = [...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === "common.cancel");
  return { dialog, confirm, cancel, onConfirm, onCancel };
}

describe("download confirmation from quick start", () => {
  it("waits for explicit confirmation when there are model terms, even with download consent already given", async () => {
    const { dialog, confirm, onConfirm } = show({ modelTerms });
    expect(dialog?.textContent).toContain(modelTerms.name);
    expect(dialog?.querySelector("a")?.textContent?.trim()).toBe(modelTerms.licence.name);
    expect(dialog?.querySelector("a")?.getAttribute("href")).toBe(modelTerms.licence.url);
    expect(dialog?.textContent).toContain("models.families.open");
    expect(dialog?.textContent).toContain("models.families.originalOnRequest");
    expect(dialog?.querySelector('input[type="checkbox"]')).toBeNull();
    expect(confirm?.disabled).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();

    await act(async () => confirm?.click());
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(setConsent).not.toHaveBeenCalled();
  });

  it("skips the ordinary download question if consent was given and the files fit", () => {
    const { dialog, onConfirm } = show();
    expect(dialog).toBeNull();
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("cancels an installable plan without confirming the setup", async () => {
    const { confirm, cancel, onConfirm, onCancel } = show({ modelTerms });
    expect(confirm?.disabled).toBe(false);

    await act(async () => cancel?.click());

    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(setConsent).not.toHaveBeenCalled();
  });

  it("blocks confirmation when an updated download plan no longer fits", async () => {
    const { dialog, confirm, onConfirm, onCancel } = show({ modelTerms });
    expect(confirm?.disabled).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();

    const sizeText = "8 KiB";
    const updated = show({ modelTerms, sizeText, need: 8192, onConfirm, onCancel });
    expect(updated.dialog).toBe(dialog);
    expect(updated.dialog?.textContent).toContain(sizeText);
    expect(updated.dialog?.textContent).toContain("downloads.noSpace");
    expect(updated.confirm?.disabled).toBe(true);

    await act(async () => updated.confirm?.click());

    expect(onConfirm).not.toHaveBeenCalled();
    expect(setConsent).not.toHaveBeenCalled();
  });

  it("shows the model terms but prevents download when there is not enough free space", () => {
    const { dialog, confirm, onConfirm } = show({ modelTerms, free: 512 });
    expect(dialog?.textContent).toContain("downloads.noSpace");
    expect(dialog?.textContent).toContain(modelTerms.name);
    expect(confirm?.disabled).toBe(true);
    act(() => confirm?.click());
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("requires fresh confirmation for the exact missing model after an offline resume fails", async () => {
    const file = { id: "weights", name: "Weights", role: "model", bytes: 1024, required: true };
    const minimum = {
      set: "recommended", family: modelTerms.id, name: modelTerms.name, quant: "test", fit: "test",
      files: [{ ...file, presence: "missing" as const }], model_terms: modelTerms,
      builds: [{ id: "engine", name: "Engine", bytes: 1024, installed: true }],
      missing_bytes: file.bytes, gated: false, models_ready: false,
      picture_family: modelTerms.id, picture_name: modelTerms.name,
    };
    const missing: FirstRunReport = {
      passed: false, how: null, low_memory: false, mode: "local",
      gpu: { name: null, vram_bytes: 0 }, ram_bytes: 0, verdict: "ready", reason: "",
      exits: [], recommended_set: minimum.set, free_bytes: 4096, minimum, sets: [],
    };
    const ready: FirstRunReport = {
      ...missing,
      minimum: {
        ...minimum, files: [{ ...file, presence: "installed" }], missing_bytes: 0, models_ready: true,
      },
    };
    const firstRun = vi.mocked(api.firstRun).mockResolvedValue(missing);
    const start = vi.mocked(api.firstRunStart)
      .mockRejectedValueOnce(new SetupError("offline", "Connection lost"))
      .mockResolvedValue({ installed: true });
    const button = (label: string) => [...host.querySelectorAll("button")]
      .find((candidate) => candidate.textContent?.trim() === label);
    const refresh = () => act(async () => { window.dispatchEvent(new Event(SELECTION_CHANGED)); });

    await act(async () => root.render(createElement(StrictMode, null, createElement(GettingStarted))));
    expect(button("strip.download")?.disabled).toBe(false);
    expect(button("strip.example")).toBeUndefined();
    expect(start).not.toHaveBeenCalled();

    await act(async () => button("strip.download")?.click());
    expect(button("setup.downloadOne")?.disabled).toBe(false);
    expect(start).not.toHaveBeenCalled();
    await act(async () => button("setup.downloadOne")?.click());
    expect(start.mock.calls).toEqual([[]]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("strip.failed");
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    start.mockClear();

    firstRun.mockResolvedValue(ready);
    await refresh();
    expect(button("strip.example")?.disabled).toBe(false);
    expect(button("strip.download")).toBeUndefined();
    expect(start).not.toHaveBeenCalled();

    firstRun.mockResolvedValue(missing);
    await refresh();
    expect(button("strip.example")).toBeUndefined();
    expect(button("strip.download")?.disabled).toBe(false);
    expect(start).not.toHaveBeenCalled();

    await act(async () => button("strip.download")?.click());
    const retryDialog = host.querySelector('[role="alertdialog"]');
    expect(retryDialog?.textContent).toContain(modelTerms.name);
    expect(retryDialog?.querySelector("a")?.getAttribute("href")).toBe(modelTerms.licence.url);
    expect(button("setup.downloadOne")?.disabled).toBe(false);
    expect(start).not.toHaveBeenCalled();

    firstRun.mockResolvedValue({ ...missing, free_bytes: minimum.missing_bytes - 1 });
    await refresh();
    expect(host.querySelector('[role="alertdialog"]')?.textContent).toContain("downloads.noSpace");
    expect(button("setup.downloadOne")?.disabled).toBe(true);
    await act(async () => button("setup.downloadOne")?.click());
    expect(start).not.toHaveBeenCalled();

    firstRun.mockResolvedValue(missing);
    await refresh();
    expect(button("setup.downloadOne")?.disabled).toBe(false);
    expect(start).not.toHaveBeenCalled();
    await act(async () => button("setup.downloadOne")?.click());
    expect(start.mock.calls).toEqual([[]]);
    expect(setConsent).not.toHaveBeenCalled();
  });
});
