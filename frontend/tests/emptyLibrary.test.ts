import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCreate } from "../src/components/create/createStore";
import EmptyLibrary from "../src/components/home/EmptyLibrary";
import type { SetupComponent, SetupStatus } from "../src/lib/api";
import type { ModelCard } from "../src/lib/art";
import type { FamilyView, Overview, PartFile, SetView } from "../src/lib/families";
import { fmtBytes } from "../src/lib/format";
import i18n from "../src/lib/i18n";

vi.mock("../src/components/models/assetsStore", () => ({
  useAssets: (select: (state: { aside: null; waiting: never[] }) => unknown) => select({ aside: null, waiting: [] }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const engineId = "sd-engine-cuda12";
const weightId = "model-q4";
const setId = "starter";
const engineSize = 64 * 1024 ** 2;
const weightSize = 2 * 1024 ** 3;

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((accept) => { resolve = accept; });
  return { promise, resolve };
}

function component(id: string, size: number, installed: boolean): SetupComponent {
  return {
    id, name: id, purpose: "", requirement: "required", delivery: "download", size, installed,
    bytesOnDisk: installed ? size : 0, spaceNeeded: installed ? 0 : size, missing: installed ? [] : [id],
  };
}

function overview(weightsInstalled: boolean, recommended = true): Overview {
  const file: PartFile = {
    id: weightId, name: weightId, role: "diffusion", slot: "model", quant: "Q4", bytes: weightSize,
    file: "weights/model.gguf", presence: weightsInstalled ? "installed" : "missing", required: true,
  };
  const missing = weightsInstalled ? [] : [file];
  const missingBytes = weightsInstalled ? 0 : weightSize;
  const compat = recommended
    ? { state: "works", reason: "works", text: "Works" } as const
    : { state: "installs_wont_run", reason: "family_not_enabled", text: "Unavailable" } as const;
  const files = {
    files_total: 1, files_on_disk: Number(weightsInstalled), complete: weightsInstalled,
    missing, missing_bytes: missingBytes,
  };
  const family: FamilyView = {
    ...files,
    id: "test-family", name: "Test family", engine: "sdcpp", compat, licence: { name: null, url: null },
    access: "open", original_access: null, can: [],
    defaults: { steps: null, guidance: null, sampler: null, width: null, height: null, size_multiple: null },
    lora_weight: 1, memory_min_bytes: null, variants: [], slots: [], pick: null, files: [file], blocking: [],
  };
  const set: SetView = {
    ...files,
    id: setId, name: "Starter", role: "create", role_text: "Creation", families: [family.id],
    for_gb: { from: 8, with_swap_from: 4 }, compat, wont_run: recommended ? [] : [family.id], recommended, fit: "fits",
  };
  return {
    schema_version: 1, revision: 1, updated: null, origin: "shipped", checked_at: null, refused: null,
    vram_bytes: 8 * 1024 ** 3, recommended_set: recommended ? setId : null, formats: [], lora_any_format: "",
    families: [family], sets: [set], on_disk_bytes: 0, free_bytes: null, url: "", offline: false,
  };
}

describe("one-click installation from the empty Home library", () => {
  let host: HTMLDivElement;
  let root: Root;
  let previousModels: ModelCard[];

  beforeEach(async () => {
    previousModels = useCreate.getState().models;
    host = document.createElement("div");
    root = createRoot(host);
    if (i18n.language !== "en") {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response()));
      await i18n.changeLanguage("en");
    }
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    useCreate.setState({ models: previousModels });
    vi.unstubAllGlobals();
  });

  async function render(
    weightsInstalled: boolean,
    engineInstalled: boolean,
    recommended = true,
    replyStatus: (status: SetupStatus) => Response | Promise<Response> = (status) => Response.json(status),
  ) {
    const catalog = overview(weightsInstalled, recommended);
    const installedEngine = component(engineId, engineSize, true);
    const setup: SetupStatus = {
      components: [
        component(engineId, engineSize, engineInstalled), component(weightId, weightSize, weightsInstalled),
        component("other-engine", engineSize, false),
      ],
      active: null, ready: false, updates: [], downloadPending: 0, driverOk: true, llamaBuild: "", llamaNote: null,
      modelsDir: "", freeBytes: null, gpu: { nvidia: true, cuda13Ok: true, minDriver: 580, minCompute: "7.5", cards: [] },
      firstRun: { passed: true, how: "look_around", lowMemory: false, waitsForExit: false },
    };
    const request = vi.fn<typeof fetch>(async (url) => {
      const path = String(url);
      if (path.endsWith("/families")) return Response.json(catalog);
      if (path.endsWith("/setup/status")) return replyStatus(setup);
      if (path.endsWith("/families/install")) {
        setup.components[0] = installedEngine;
        return Response.json({ ids: [engineId], bytes: engineSize });
      }
      throw new Error(`Unexpected request for ${path}`);
    });
    vi.stubGlobal("fetch", request);
    useCreate.setState({ models: [{ family: "test-family", components: [engineId, weightId] } as ModelCard] });
    await act(async () => { root.render(createElement(EmptyLibrary, { reason: null })); });
    return request;
  }

  it("offers the missing engine by its download size when all model files are already installed", async () => {
    const request = await render(true, false);

    const install = host.querySelector<HTMLButtonElement>("button.cr-main");
    expect(install?.textContent).toBe(i18n.t("home.library.install", { name: "Starter", size: fmtBytes(engineSize) }));
    await act(async () => { install?.click(); });
    const installs = request.mock.calls.filter(([url]) => String(url).endsWith("/families/install"));
    expect(installs).toEqual([[expect.any(String), expect.objectContaining({
      method: "POST", body: JSON.stringify({ set: setId }),
    })]]);
    expect(host.querySelector("button.cr-main")).toBeNull();
  });

  it("offers the full download when the model files and engine are missing", async () => {
    await render(false, false);
    expect(host.querySelector("button.cr-main")?.textContent)
      .toBe(i18n.t("home.library.install", { name: "Starter", size: fmtBytes(weightSize + engineSize) }));
  });

  it("waits for the download status before showing the total or offering installation", async () => {
    const first = deferredResponse();
    const retry = deferredResponse();
    const replyStatus = vi.fn<(status: SetupStatus) => Promise<Response>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(retry.promise);
    const request = await render(false, false, true, replyStatus);
    const expectNoOffer = () => {
      expect(host.querySelector("button.cr-main")).toBeNull();
      expect(host.textContent).not.toContain(fmtBytes(weightSize));
    };
    expectNoOffer();

    await act(async () => {
      first.resolve(Response.json({ error: "setup_unavailable", detail: "Setup status unavailable" }, { status: 503 }));
    });
    expectNoOffer();
    const retryButton = host.querySelector<HTMLButtonElement>('[role="alert"] button');
    expect(retryButton?.textContent).toBe(i18n.t("projects.save.retry"));

    await act(async () => { retryButton?.click(); });
    expect(replyStatus).toHaveBeenCalledTimes(2);
    expectNoOffer();

    await act(async () => { retry.resolve(Response.json(replyStatus.mock.calls[1][0])); });
    expect(host.querySelector("button.cr-main")?.textContent)
      .toBe(i18n.t("home.library.install", { name: "Starter", size: fmtBytes(weightSize + engineSize) }));
    expect(request.mock.calls.some(([url]) => String(url).endsWith("/families/install"))).toBe(false);
  });

  it.each([
    { state: "all parts of the recommended set are ready", engineInstalled: true, recommended: true },
    { state: "the set is unavailable on this machine", engineInstalled: false, recommended: false },
  ])("links to Models when $state", async ({ engineInstalled, recommended }) => {
    await render(true, engineInstalled, recommended);
    expect(host.querySelector("button.cr-main")).toBeNull();
    expect(host.querySelector("button.cr-chip")?.textContent).toBe(i18n.t("home.library.toModels"));
  });
});
