import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, type SetupStatus } from "../src/lib/api";
import { familiesApi, type Overview } from "../src/lib/families";
import { useStore } from "../src/store";
import { RECOMMENDED, useModels } from "../src/components/models/modelsStore";
import SettingsHost from "../src/components/settings/SettingsHost";
import ModelsSection from "../src/components/setup/ModelsSection";
import i18n from "../src/lib/i18n";

vi.mock("../src/components/setup/VisionDevice", () => ({ default: () => null }));
vi.mock("../src/components/setup/PresetsSection", () => ({ default: () => null }));
vi.mock("../src/components/settings/MemorySection", () => ({ default: () => null }));
vi.mock("../src/components/settings/EnginesSection", () => ({ MachineCheck: () => null }));
vi.mock("../src/components/settings/SettingsModal", () => ({
  default: ({ panes }: { panes: { models: ReactNode } }) => panes.models,
}));

const overview = {
  families: [{
    name: "Krea 2", id: "krea2",
    files: [{ id: "one", role: "diffusion" }], missing: [],
    variants: [{ files: [{ id: "two", role: "diffusion" }] }],
    slots: [
      { choices: [{ id: "three", role: "uncond_diffusion" }] },
      { choices: [{ id: "encoder", role: "text_encoder" }] },
    ],
    optional_files: [{ id: "vae", role: "vae" }],
  }],
} as unknown as Overview;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.spyOn(api, "setupDownload").mockRejectedValue(new Error("No downloads in tests"));
  vi.spyOn(api, "setupStatus").mockResolvedValue({
    gpu: { cuda13Ok: true, cudaBuild: "cuda13" }, active: null, modelsDir: "/models", freeBytes: 16,
    components: [
      ["one", "Generator full"], ["two", "Generator Q4_K_M"], ["three", "Negative branch"],
      ["encoder", "Text Q4_K_M"], ["vae", "VAE"], ["runtime", "Engine CUDA"],
    ].map(([id, name]) => ({ id, name, delivery: "download", size: 1, bytesOnDisk: 0, installed: false })),
  } as unknown as SetupStatus);
  vi.spyOn(api, "engineSettings").mockResolvedValue({ choices: { local_backend: ["auto", "gpu"], run_mode: [] }, selection: {}, version: "1" });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("offers downloads only for supporting files and leads to the main Models catalogue", async () => {
  vi.spyOn(familiesApi, "overview").mockResolvedValue(overview);
  const change = vi.spyOn(useStore.getState(), "setSection").mockImplementation(() => {});
  const choose = vi.spyOn(useModels.getState(), "setTab").mockImplementation(() => {});
  const close = vi.fn();
  await act(async () => root.render(<SettingsHost target="models" request={1} onClose={close} />));
  expect(host.textContent).not.toContain("Generator");
  expect(host.textContent).not.toContain("Negative branch");
  const parts = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.trim() === i18n.t("partsBrowser.title"));
  act(() => parts!.click());
  expect(Array.from(host.querySelectorAll('[role="group"]'), (node) => node.getAttribute("aria-label")))
    .toEqual(["Text Q4_K_M", "VAE", "Engine CUDA"]);
  const open = Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.trim() === i18n.t("queue.openModels"));
  act(() => open!.click());
  expect(choose).toHaveBeenCalledWith(RECOMMENDED);
  expect(change).toHaveBeenCalledWith("models");
  expect(close).toHaveBeenCalledOnce();
  expect(api.setupDownload).not.toHaveBeenCalled();
});

it("does not flash the complete weights list or offer unknown downloads if roles are unavailable", async () => {
  vi.spyOn(familiesApi, "overview").mockRejectedValueOnce(new Error("offline")).mockResolvedValue(overview);
  await act(async () => root.render(<ModelsSection />));
  expect(host.textContent).not.toContain("Generator");
  expect(host.textContent).toContain("GPU (CUDA)");
  expect(host.querySelectorAll('[role="group"]')).toHaveLength(0);
  await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  expect(host.textContent).toContain("VAE");
  expect(host.textContent).not.toContain("Generator");
  expect(api.setupDownload).not.toHaveBeenCalled();
});

it("finds shared parts by family and quant, filters by installation and keeps engine builds separate", async () => {
  vi.spyOn(familiesApi, "overview").mockResolvedValue(overview);
  await act(async () => root.render(<ModelsSection parts />));
  const field = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  const enter = (query: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, query);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await enter("Krea Q4KM");
  expect(host.querySelectorAll("details[open]")).toHaveLength(1);
  expect(host.textContent).toContain("Text Q4_K_M");
  expect(host.textContent).not.toContain("Engine CUDA");
  const filter = host.querySelector<HTMLSelectElement>("select")!;
  await act(async () => { filter.value = "installed"; filter.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(host.textContent).toContain(i18n.t("partsBrowser.empty"));
  expect(api.setupDownload).not.toHaveBeenCalled();
});

it("keeps the query typed while the family index loads, without offering unidentified files", async () => {
  let finish!: (index: typeof overview) => void;
  vi.spyOn(familiesApi, "overview").mockReturnValue(new Promise<typeof overview>(resolve => { finish = resolve; }));
  await act(async () => root.render(<ModelsSection parts />));
  const field = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  expect(host.textContent).toContain(i18n.t("models.loading"));
  expect(host.querySelectorAll('[role="group"]')).toHaveLength(0);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "Krea Q4KM");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => finish(overview));
  expect(host.querySelector('input[type="search"]')).toBe(field);
  expect(field.value).toBe("Krea Q4KM");
  expect(host.querySelectorAll("details[open]")).toHaveLength(1);
  expect(host.textContent).toContain("Text Q4_K_M");
  expect(api.setupDownload).not.toHaveBeenCalled();
});
