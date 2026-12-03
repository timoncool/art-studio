import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ModelPicker from "../src/components/create/ModelPicker";
import { missingFor } from "../src/components/create/modelDownload";
import { useModelPick, type ModelView } from "../src/components/create/modelPick";
import { api, type SetupComponent, type SetupStatus } from "../src/lib/api";
import { art, type ModelCard } from "../src/lib/art";
import { fmtBytes } from "../src/lib/format";
import en from "../src/locales/en.json";

const encoder = "text-encoder-revision";
const weights = "installed-weights";
const card = {
  id: "model", name: "Test Model", place: "local", engine_name: "Test Engine",
  components: [weights, encoder], unavailable: { code: "not_installed", detail: "Encoder required" },
} as ModelCard;

function component(id: string, overrides: Partial<SetupComponent> = {}): SetupComponent {
  return {
    id, name: "Catalogue component", purpose: "", requirement: "optional", delivery: "download",
    installed: false, size: 120, bytesOnDisk: 25, spaceNeeded: 95, missing: ["never-use-filename.gguf"],
    ...overrides,
  };
}

const installed = component(weights, { installed: true, size: 0 });

function status(components: SetupComponent[]): SetupStatus {
  return {
    components, ready: false, updates: [], downloadPending: 0, driverOk: true, llamaBuild: "", llamaNote: null,
    modelsDir: "", freeBytes: 500, gpu: { nvidia: false, cuda13Ok: false, minDriver: 0, minCompute: "", cards: [] },
    active: null, firstRun: { passed: true, how: null, lowMemory: false, waitsForExit: false },
  };
}

let host: HTMLDivElement;
let root: Root;
const pick = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(api, "setupDownload").mockImplementation(async () => ({ download: {
    id: "job", ids: [encoder], status: "completed", phase: "", downloaded: 120, total: 120,
    speedBps: 0, waitingS: 0, parts: [], startedAt: 0, updatedAt: 0,
  } }));
  vi.spyOn(art, "create").mockRejectedValue(new Error("Unexpected launch"));
  vi.spyOn(art, "installQuant").mockRejectedValue(new Error("Unexpected fallback install"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function render(model = card, view: ModelView = "list") {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  await act(async () => {
    useModelPick.setState({ view });
    root.render(<I18nextProvider i18n={i18n}><ModelPicker models={[model]} current={undefined} onPick={pick} /></I18nextProvider>);
  });
}

function chooseButton() {
  const label = en.create.pick.choose.replace("{{name}}", card.name);
  const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!button) throw new Error("Model choice button not found");
  return button;
}

function downloadButton(container: ParentNode = host) {
  const button = [...container.querySelectorAll("button")].find((item) => item.textContent === en.setup.downloadOne);
  if (!button) throw new Error("Download button not found");
  return button;
}

function expectNoLaunch() {
  expect(pick).not.toHaveBeenCalled();
  expect(art.create).not.toHaveBeenCalled();
  expect(art.installQuant).not.toHaveBeenCalled();
}

it.each(["list", "grid"] as const)("views and picks a downloadable model in the %s without starting setup", async (view) => {
  vi.spyOn(api, "setupStatus").mockResolvedValue(status([installed, component(encoder)]));
  await render(card, view);
  expectNoLaunch();
  expect(api.setupDownload).not.toHaveBeenCalled();
  expect(chooseButton().disabled).toBe(false);

  if (view === "grid") {
    await act(async () => chooseButton().dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(host.textContent).toContain(en.create.pick.noExamples);
    expectNoLaunch();
    expect(api.setupDownload).not.toHaveBeenCalled();
  }

  await act(async () => chooseButton().click());
  expect(pick).toHaveBeenCalledExactlyOnceWith(card.id);
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(api.setupDownload).not.toHaveBeenCalled();
  expect(art.create).not.toHaveBeenCalled();
  expect(art.installQuant).not.toHaveBeenCalled();
});

it.each(["list", "grid"] as const)("shows the reason and blocks an unsupported backend in the %s", async (view) => {
  vi.spyOn(api, "setupStatus").mockResolvedValue(status([installed, component(encoder)]));
  const detail = "The backend cannot load on this device";
  await render({ ...card, unavailable: { code: "engine_library_failed", detail } }, view);
  expect(host.textContent).toContain(en.create.unavailable.engine_library_failed);
  const button = host.querySelector<HTMLButtonElement>(`button[title="${detail}"]`);
  if (!button) throw new Error("Unavailable model choice button not found");
  expect(button.disabled).toBe(true);
  await act(async () => button.click());
  expectNoLaunch();
  expect(api.setupDownload).not.toHaveBeenCalled();
});

it("offers the exact missing component, and only confirmation starts the download", async () => {
  const setupStatus = vi.spyOn(api, "setupStatus").mockResolvedValue(status([
    installed, component(encoder, { name: "Text encoder", spaceNeeded: 140 }), component("optional-preview"),
  ]));
  await render();
  expect(api.setupDownload).not.toHaveBeenCalled();
  expect(downloadButton().disabled).toBe(false);
  await act(async () => downloadButton().click());
  const dialog = host.querySelector('[role="alertdialog"]');
  if (!dialog) throw new Error("Install confirmation not found");
  expect(dialog.textContent).toContain("Text encoder");
  expect(dialog.textContent).not.toContain(weights);
  expect(dialog.textContent).not.toContain("optional-preview");
  expect(dialog.textContent).not.toContain("never-use-filename.gguf");
  expect(dialog.textContent).toContain(`Total ${fmtBytes(120)}. Download ${fmtBytes(95)}. Needs ${fmtBytes(140)} on disk.`);
  expect(api.setupDownload).not.toHaveBeenCalled();
  expect(setupStatus).toHaveBeenCalledTimes(1);

  await act(async () => downloadButton(dialog).click());
  expect(api.setupDownload).toHaveBeenCalledExactlyOnceWith([encoder]);
  expectNoLaunch();
});

it.each([
  { rows: [], message: en.create.install.unknownPart.replace("{{id}}", encoder) },
  { rows: [component(encoder, { size: NaN })], message: en.create.install.unknownSize.replace("{{id}}", encoder) },
  { rows: [component(encoder, { size: 0, bytesOnDisk: 0 })], message: en.create.install.unknownSize.replace("{{id}}", encoder) },
])("blocks incomplete metadata: $message", async ({ rows, message }) => {
  const setupStatus = vi.spyOn(api, "setupStatus").mockResolvedValue(status([installed, ...rows]));
  await render();
  expect(host.querySelector('[role="status"]')?.textContent).toBe(message);
  expect(host.textContent).not.toContain(fmtBytes(0));
  expect(chooseButton().disabled).toBe(true);
  await act(async () => chooseButton().click());
  expect(downloadButton().disabled).toBe(true);
  await act(async () => downloadButton().click());
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(setupStatus).toHaveBeenCalledTimes(1);
  expect(api.setupDownload).not.toHaveBeenCalled();
  expectNoLaunch();
});

it("keeps an unreadable model plan disabled without exposing diagnostics and allows retry after reopening", async () => {
  const path = "C:/test/model-path";
  const rawBody = '{"error":"setup status failed"}';
  let rejectStatus!: (error: Error) => void;
  const setupStatus = vi.spyOn(api, "setupStatus").mockReturnValueOnce(
    new Promise((_, reject) => { rejectStatus = reject; }),
  ).mockResolvedValue(status([installed, component(encoder)]));
  await render();
  expect(host.querySelector('[role="status"]')?.textContent).toBe(en.models.loading);
  expect(downloadButton().disabled).toBe(true);
  await act(async () => rejectStatus(new Error(`Status unavailable at ${path}: ${rawBody}`)));
  expect(host.querySelector('[role="status"]')?.textContent).toBe(en.models.alert.unread);
  expect(host.textContent).not.toContain(path);
  expect(host.textContent).not.toContain(rawBody);
  expect(downloadButton().disabled).toBe(true);
  await act(async () => downloadButton().click());
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(api.setupDownload).not.toHaveBeenCalled();

  await act(async () => root.render(null));
  await render();
  expect(setupStatus).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(downloadButton().disabled).toBe(false);
  await act(async () => downloadButton().click());
  const dialog = host.querySelector('[role="alertdialog"]');
  if (!dialog) throw new Error("Install confirmation not found");
  expect(api.setupDownload).not.toHaveBeenCalled();
  await act(async () => downloadButton(dialog).click());
  expect(api.setupDownload).toHaveBeenCalledExactlyOnceWith([encoder]);
  expectNoLaunch();
});

it("distinguishes a missing required list from a known installed set with no optional rows", async () => {
  const setup = status([installed]);
  vi.spyOn(api, "setupStatus").mockResolvedValue(setup);
  const known = { ...card, components: [weights], unavailable: null };
  expect(missingFor(known, setup).kind).toBe("ready");
  const legacy = { ...card, components: undefined } as unknown as ModelCard;
  expect(missingFor(legacy, setup).kind).toBe("unresolved");
  await render(legacy);
  expect(host.querySelector('[role="status"]')?.textContent).toBe(en.create.install.unknownParts);
  expect(downloadButton().disabled).toBe(true);
  expect(api.setupDownload).not.toHaveBeenCalled();
  expectNoLaunch();
});
