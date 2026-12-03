import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CreateScreen from "../src/components/create/CreateScreen";
import { useCreate } from "../src/components/create/createStore";
import { useFeed } from "../src/components/create/feedStore";
import { useFeedSearch } from "../src/components/create/search/feedSearch";
import { section } from "../src/components/create/sections/parts";
import type { ModelCard } from "../src/lib/art";
import type { FamilyView, Overview, PartFile } from "../src/lib/families";
import { troubleOf, useFamilies } from "../src/components/models/familiesStore";
import { failureView } from "../src/components/models/modelsLogic";
import { SetupError } from "../src/lib/api";
import { ArtError } from "../src/lib/art";
import en from "../src/locales/en.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const vae: PartFile = { id: "vae", name: "ae.safetensors", role: "vae", slot: "vae", quant: null, bytes: 300, file: "ae.safetensors", presence: "missing", required: true };
const main: PartFile = { id: "m", name: "m.gguf", role: "diffusion", slot: "diffusion", quant: "Q4", bytes: 4000, file: "m.gguf", presence: "installed", required: true };
const family: FamilyView = {
  id: "fam", name: "Fam", engine: "e", compat: { state: "works", reason: "works", text: "ok" }, licence: { name: null, url: null }, access: "open", original_access: null,
  can: [], defaults: { steps: null, guidance: null, sampler: null, width: null, height: null, size_multiple: null }, lora_weight: 1, memory_min_bytes: 6 * 1024 ** 3,
  variants: [], slots: [], pick: null, files: [main, vae], files_total: 2, files_on_disk: 1, complete: false, missing: [vae], missing_bytes: 300,
  blocking: [{ slot: "vae", text: "Fam needs a file: VAE." }],
};
const overview = { families: [family], sets: [], formats: [], free_bytes: 10_000, recommended_set: null } as unknown as Overview;
const model = {
  id: "m1", name: "M1", engine: "e", engine_name: "E", family: "fam", place: "local", unavailable: { code: "not_installed", detail: "" }, components: [], params: [],
  caps: { create: true, refine: true, mask: "native", edit_by_words: false, references: 0, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: true },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 },
} as unknown as ModelCard;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("fetch", (url: string) => (url.endsWith("/families/install")
    ? Promise.resolve(new Response(JSON.stringify({ download: {}, ids: ["vae"], bytes: 300, free_bytes: 10_000, outdated: { files: [], text: null }, unrecognised: { files: [], text: null }, wont_run: [] })))
    : Promise.reject(new Error("no service in this test"))));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useFamilies.setState({ overview, phase: "ready", quants: {}, asking: null, cards: [], components: [], last: null, installProblem: null });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  useCreate.setState({ panelOpen: false });
  useFeedSearch.getState().closeSearch();
  useFeed.setState({ hidden: [] });
});

it("opens a found picture on the Create screen and moves to the next when it is hidden", async () => {
  const found = ["first", "second"].map((id) => ({
    id, prompt: `Found ${id}`, width: 64, height: 64, created_at: 1, seed: 1, model: "m",
    operation: "create", parent: null, task: null, project: "outside", favorite: false, disliked: false,
  }));
  await act(async () => root.render(createElement(CreateScreen)));
  await act(async () => {
    useCreate.setState({ viewing: null, tasksOpen: true, tasks: [] });
    useFeedSearch.setState({ open: true, state: { ...useFeedSearch.getState().state, words: "Found" },
      found, phase: "ready" });
  });
  const button = host.querySelector<HTMLButtonElement>('[data-cell="work:first"] button.cr-cell-main');
  expect(button).toBeTruthy();
  await act(async () => button!.click());
  expect(document.querySelector(".lx-overlay")?.getAttribute("aria-label")).toBe("Found first");
  await act(async () => useFeed.setState({ hidden: ["first"] }));
  expect(document.querySelector(".lx-overlay")?.getAttribute("aria-label")).toBe("Found second");
  await act(async () => useFeed.setState({ hidden: ["first", "second"] }));
  expect(document.querySelector(".lx-overlay")).toBeNull();
});

const hidden = (element: Element) => element.closest("[inert], [aria-hidden='true']") !== null;

describe("the install question of the Create form with the settings panel closed", () => {
  it("is drawn outside the closed panel and its Confirm can be reached", async () => {
    await act(async () => { root.render(createElement(CreateScreen)); });
    useCreate.setState({ panelOpen: false, models: [model], modelId: model.id, loaded: true });
    await act(async () => { await Promise.resolve(); });
    const panel = host.querySelector("aside.cr-panel");
    expect(panel?.hasAttribute("inert")).toBe(true);

    act(() => { section.problems(model)[0].fix?.run(); });

    const dialog = host.querySelector("[role='alertdialog']");
    expect(dialog).not.toBeNull();
    expect(panel?.contains(dialog)).toBe(false);
    const buttons = [...dialog!.querySelectorAll("button")];
    expect(buttons.length).toBeGreaterThan(1);
    for (const button of buttons) expect(hidden(button)).toBe(false);

    const confirm = buttons[buttons.length - 1];
    await act(async () => { confirm.click(); await Promise.resolve(); });
    expect(useFamilies.getState().last?.consent.ask).toMatchObject({ family: "fam", only: ["vae"] });
    expect(useFamilies.getState().asking).toBeNull();
  });

  it("shows the result line of the install outside the closed panel", async () => {
    await act(async () => { root.render(createElement(CreateScreen)); });
    act(() => { useFamilies.setState({ installProblem: { code: "offline", text: "No network.", seconds: null, keyOf: null, url: null } }); });
    const note = [...host.querySelectorAll("[role='alert']")].find((one) => one.textContent?.includes("No network."));
    expect(note).toBeDefined();
    expect(hidden(note!)).toBe(false);
  });

  it("keeps the words and the code of a service that answered with an error", () => {
    expect(troubleOf(new ArtError("engine_busy", "The engine is busy.", {}))).toMatchObject({ code: "engine_busy", text: "The engine is busy." });
    expect(troubleOf(new SetupError("bad_path", "No such folder."))).toMatchObject({ code: "bad_path", text: "No such folder." });
    expect(troubleOf(new TypeError("Failed to fetch"))).toMatchObject({ code: null, text: null });
  });

  it("tells a network failure in the window's words, never the raw message", async () => {
    await act(async () => { root.render(createElement(CreateScreen)); });
    act(() => { useFamilies.setState({ installProblem: failureView(new TypeError("Failed to fetch")) }); });
    const note = [...host.querySelectorAll("[role='alert']")].find((one) => one.textContent?.includes(en.models.error.offline));
    expect(note).toBeDefined();
    expect(note?.textContent).not.toContain("Failed to fetch");
    expect(note?.textContent).not.toContain("(window)");
  });
});
