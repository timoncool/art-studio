import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCreate } from "../src/components/create/createStore";
import { useAssets } from "../src/components/models/assetsStore";
import { FiltersMenu, PresetsMenu } from "../src/components/models/FilterMenus";
import { filterCount } from "../src/components/models/filterCount";
import { filtersFor, toggleFamily } from "../src/components/models/modelsLogic";
import ModelsScreen from "../src/components/models/ModelsScreen";
import { useModels } from "../src/components/models/modelsStore";
import type { ModelCard } from "../src/lib/art";
import type { SourceInfo } from "../src/lib/catalog";
import i18n from "../src/lib/i18n";

it("keeps name-only Civitai searches separate from exact bases", () => {
  const site = { many_families: true, sorts: ["downloads"] as SourceInfo["sorts"], name_only_families: ["p-h3-image", "iris"] };
  expect(filtersFor(site, ["iris", "krea", "p-h3-image"]).families).toEqual(["krea"]);
  expect(toggleFamily(site, ["krea"], "p-h3-image")).toEqual(["p-h3-image"]);
  expect(toggleFamily(site, ["p-h3-image"], "krea")).toEqual(["krea"]);
  expect(toggleFamily(site, ["p-h3-image"], "p-h3-image")).toEqual([]);
});

const off = { installed: false, early: false, paid: false, banned: false };
const initial = useModels.getInitialState();

it("counts every enabled secondary filter and only counts hidden authors when enabled", () => {
  expect(filterCount(off, false, 3)).toBe(0);
  expect(filterCount({ ...off, installed: true }, true, 3)).toBe(2);
  expect(filterCount({ ...off, installed: true, banned: true }, true, 3)).toBe(5);
  expect(filterCount({ ...off, early: true, paid: true, banned: true }, false, 0)).toBe(2);
});

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  useModels.setState({ hide: off, favouritesOnly: false, banned: [] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useModels.setState(initial, true);
  useCreate.setState(useCreate.getInitialState(), true);
  useAssets.setState(useAssets.getInitialState(), true);
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("omits zero and counts only the hidden authors of the selected source", async () => {
  await act(async () => root.render(createElement(FiltersMenu, { source: "civitai" })));
  const summary = host.querySelector("summary");
  expect(summary?.textContent).toBe("Filters");
  await act(async () => useModels.setState({
    favouritesOnly: true,
    hide: { ...off, installed: true },
    banned: ["civitai:ann", "civitai:bob", "civitai:cam", "civitai-other:dan"],
  }));
  expect(summary?.textContent).toBe("Filters (2)");
  await act(async () => useModels.getState().setHide({ banned: true }));
  expect(summary?.textContent).toBe("Filters (5)");
  await act(async () => root.render(createElement(FiltersMenu, { source: "civitai-other" })));
  expect(summary?.textContent).toBe("Filters (3)");
});

it("keeps the panel open on Space activation and returns focus on Escape", async () => {
  await act(async () => root.render(createElement(FiltersMenu, { source: "civitai" })));
  const panel = host.querySelector("details")!;
  const summary = panel.querySelector("summary")!;
  const paidLabel = [...panel.querySelectorAll("label")].find((label) => label.textContent === "Hide paid")!;
  const paid = paidLabel.querySelector("input")!;
  panel.open = true;
  paid.focus();
  expect(document.activeElement).toBe(paid);
  const space = { key: " ", code: "Space", bubbles: true, cancelable: true };
  await act(async () => {
    expect(paid.dispatchEvent(new KeyboardEvent("keydown", space))).toBe(true);
    expect(paid.dispatchEvent(new KeyboardEvent("keyup", space))).toBe(true);
    // Happy DOM does not synthesize the click from native Space activation.
    paid.click();
  });
  expect(paid.checked).toBe(true);
  expect(useModels.getState().hide.paid).toBe(true);
  expect(panel.open).toBe(true);
  expect(document.activeElement).toBe(paid);
  expect(summary.textContent).toBe("Filters (1)");

  await act(async () => {
    paid.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(panel.open).toBe(false);
  expect(document.activeElement).toBe(summary);
});

it("announces a stale preset as status and applies warning tone only to its icon", async () => {
  useModels.setState({ presetProblem: "Old" });
  await act(async () => root.render(createElement(PresetsMenu, { source: "civitai" })));
  const status = host.querySelector('[role="status"]');
  expect(status?.textContent).toContain("Old");
  expect(status?.querySelector('svg.tone-warn[aria-hidden="true"]')).not.toBeNull();
  expect(status?.matches(".bad, .warn, .tone-warn")).toBe(false);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("keeps primary controls outside the scrolling base chips", async () => {
  const civitai: SourceInfo = {
    id: "civitai", name: "Civitai", needs_key_for: [], key_set: false, key_source: null,
    environment_variable: "CIVITAI_API_KEY", adult_toggle: true, many_families: true,
    sorts: ["downloads", "newest"], periods: true,
  };
  const hub: SourceInfo = {
    ...civitai, id: "huggingface", name: "Hugging Face", environment_variable: "HF_TOKEN",
    adult_toggle: false, many_families: false, periods: false,
  };
  const model: ModelCard = {
    id: "flux", name: "FLUX", family: "flux", engine: "sdcpp", engine_name: "stable-diffusion.cpp",
    place: "local", unavailable: null, components: [], params: [],
    caps: {
      create: true, refine: false, mask: "none", edit_by_words: false, references: 0,
      lora: true, negative_prompt: false, preview: false, cancel: false, upscale: false,
    },
    defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
    size: { min_side: 64, max_side: 2048, multiple: 16, max_pixels: 4194304 },
  };
  const other = { ...model, id: "qwen", family: "qwen", name: "Qwen Image with a long family name" };
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const path = new URL(input, location.href).pathname;
    if (path === "/assets") return Response.json({ assets: [] });
    if (path === "/setup/status") return Response.json({ active: null, freeBytes: null });
    if (path === "/catalog/search") return Response.json({ items: [], next: null });
    throw new Error(`Unexpected request: ${path}`);
  }));
  useCreate.setState({ models: [model, other], modelId: model.id, loaded: true });
  useModels.setState({
    sources: [civitai, hub], sourcesPhase: "ready", tab: civitai.id, hiddenBases: [], adult: false,
    filters: { [civitai.id]: filtersFor(civitai, []), [hub.id]: filtersFor(hub, []) },
  });
  await act(async () => root.render(createElement(ModelsScreen)));

  const row = host.querySelector(".md-filters")!;
  const kind = row.querySelector(`[role="group"][aria-label="${i18n.t("models.kindFilter")}"]`)!;
  const bases = row.querySelector(`[role="group"][aria-label="${i18n.t("models.base")}"]`)!;
  const manage = bases.querySelector("summary")!;
  const sort = row.querySelector<HTMLSelectElement>(`select[aria-label="${i18n.t("models.sortLabel")}"]`)!;
  const periodSelector = `select[aria-label="${i18n.t("models.periodLabel")}"]`;
  const period = row.querySelector<HTMLSelectElement>(periodSelector)!;
  const adult = row.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${i18n.t("models.adultHint")}"]`)!;
  const summaryLabels = [...row.querySelectorAll("summary")].map((summary) => summary.textContent);
  expect(manage.textContent).toBe(i18n.t("models.bases.title"));
  expect(summaryLabels).toEqual([
    i18n.t("models.bases.title"), "Filters", i18n.t("models.presets.title"),
  ]);
  for (const control of [kind, sort, period, adult]) {
    expect(control).not.toBeNull();
  }

  const familyChips = [...bases.querySelectorAll("button")];
  expect(familyChips.map((chip) => chip.textContent)).toEqual([
    i18n.t("models.forChosen", { name: model.name }),
  ]);
  await act(async () => familyChips[0].click());
  expect(bases.querySelectorAll("button.md-pick.on")).toHaveLength(1);
  await act(async () => familyChips[0].click());
  const lora = [...kind.querySelectorAll("button")].find((button) => button.textContent === i18n.t("models.kinds.lora"))!;
  await act(async () => lora.click());
  expect(lora.getAttribute("aria-pressed")).toBe("true");
  await act(async () => {
    sort.value = "newest";
    sort.dispatchEvent(new Event("change", { bubbles: true }));
    period.value = "week";
    period.dispatchEvent(new Event("change", { bubbles: true }));
    adult.click();
  });
  expect(useModels.getState().filters[civitai.id]).toMatchObject({ sort: "newest", period: "week" });
  expect(adult.getAttribute("aria-checked")).toBe("true");

  const hubTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent === hub.name)!;
  await act(async () => hubTab.click());
  expect(hubTab.getAttribute("aria-selected")).toBe("true");
  expect(row.querySelector(periodSelector)).toBeNull();
  expect([...row.querySelectorAll("summary")].map((summary) => summary.textContent)).toEqual(summaryLabels);
  await act(async () => useModels.getState().toggleFamily(other.family));
  expect(useModels.getState().filters[hub.id].families).toEqual([other.family]);
  expect([...bases.querySelectorAll("button")].some((chip) => chip.textContent === other.name)).toBe(true);
  const management = manage.closest("details")!;
  const offered = [...management.querySelectorAll("label")].find((label) => label.textContent === other.name)!;
  await act(async () => {
    management.open = true;
    offered.querySelector("input")!.click();
  });
  expect([...bases.querySelectorAll("button")].some((chip) => chip.textContent === other.name)).toBe(false);
  expect(useModels.getState().hiddenBases).toContain(other.family);
});
