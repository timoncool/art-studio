import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { allVersionFiles, baseGroups, partialQuant } from "../src/components/models/baseCatalog";
import type { ModelInstall } from "../src/components/create/useModelInstall";
import * as notices from "../src/lib/notices";
import { InstallTrouble } from "../src/components/models/FamilyBits";
import FamilyBlock from "../src/components/models/FamilyBlock";
import { catalogueLine, requiredCount, statusOf, wantedOf } from "../src/components/models/familiesLogic";
import { downloadBase, useFamilies } from "../src/components/models/familiesStore";
import { familiesApi, type FamilyView, type Overview, type PartFile, type SetView, type Variant } from "../src/lib/families";
import i18n from "../src/lib/i18n";

const file: PartFile = {
  id: "weights", name: "Weights", role: "diffusion", slot: null, quant: "Q4", bytes: 400,
  file: "weights.gguf", presence: "installed", required: true,
};
const variant: Variant = {
  quant: "Q4", format: "q4", bytes: file.bytes, files: [file], need: { resident_bytes: 0, swap_bytes: 0 },
  fit: "fits", offload: null, installed: true, picked: true,
};
const family: FamilyView = {
  id: "family", name: "Family", engine: "engine", compat: { state: "works", reason: "works", text: "Works" },
  licence: { name: null, url: null }, access: "open", original_access: null, can: [],
  defaults: { steps: null, guidance: null, sampler: null, width: null, height: null, size_multiple: null },
  lora_weight: 1, memory_min_bytes: null, variants: [variant], slots: [],
  pick: { quant: variant.quant, reason: "pick", text: "The reason for Q4", fit: variant.fit, need: variant.need, offload: null },
  files: [file], files_total: 1, files_on_disk: 1, complete: true, missing: [], missing_bytes: 0, blocking: [],
};
const recommended: SetView = {
  id: "set", name: "Set", role: "primary", role_text: "Primary", families: [family.id], for_gb: { from: 6, with_swap_from: 4 },
  compat: family.compat, wont_run: [], recommended: true, fit: "fits",
  files_total: 1, files_on_disk: 0, complete: false, missing: [{ ...file, presence: "missing" }], missing_bytes: file.bytes,
};
const checked = new Date(2026, 11, 2, 14, 5);
const now = new Date(2026, 11, 2, 19, 30);
const lang = "en-GB";
const overview: Overview = {
  schema_version: 1, revision: 1, updated: "2026-11-23", origin: "shipped", checked_at: checked.getTime() / 1000,
  refused: null, vram_bytes: 0, recommended_set: recommended.id, formats: [], lora_any_format: "",
  families: [family], sets: [recommended], on_disk_bytes: 0, free_bytes: null, url: "", offline: false,
};

describe("neutral status summaries", () => {
  it("counts a decoder group once and never counts optional extras as missing core weights", () => {
    const identity = { ...file, id: "identity", role: "lora", required: false, presence: "missing" } as const;
    const full = { ...file, id: "vae", role: "vae", slot: "vae", required: false } as const;
    const preview = { ...full, id: "tae", slot: "tae", presence: "missing" } as const;
    const slots = [full, preview].map(part => ({
      slot: part.slot, role: part.role, label: part.id, required: false, one_of: "decoder", default: false, encoder: null, choices: [part],
    }));
    const complete = { ...family, files: [file, full, preview, identity], slots, files_total: 4, files_on_disk: 2, complete: false };
    expect(requiredCount(complete)).toEqual({ done: 2, total: 2, complete: true });
    expect(statusOf({ kind: "family", family: complete, wanted: wantedOf(complete, null) }).parts)
      .toContainEqual({ kind: "label", key: "models.families.installed" });
    const sibling = { ...complete, id: "sibling", files: [{ ...file, id: "other-model" }, full, identity] };
    expect(requiredCount(complete, sibling)).toEqual({ done: 3, total: 3, complete: true });
    const incomplete = { ...complete, files: [file, preview, identity], blocking: [{ slot: "vae", text: "No decoder" }] };
    expect(requiredCount(incomplete)).toEqual({ done: 1, total: 2, complete: false });
    expect(statusOf({ kind: "family", family: incomplete, wanted: wantedOf(incomplete, null) }).parts)
      .toContainEqual({ kind: "files", done: 1, total: 2 });
  });
  it("lists quant, size, fit and installation without a works badge", () => {
    expect(statusOf({ kind: "family", family, wanted: wantedOf(family, null) })).toEqual({
      exception: null,
      parts: [
        { kind: "quant", value: "Q4" }, { kind: "size", bytes: 400 },
        { kind: "label", key: "models.fitShort.fits" }, { kind: "label", key: "models.families.installed" },
      ],
    });
  });

  it("puts one exception first, with fit refusal above compatibility", () => {
    const compat = { state: "installs_wont_run", reason: "engine", text: "The engine cannot run it." } as const;
    expect(statusOf({ kind: "fit", fit: "does_not_fit", fitText: "Not enough memory.", compat })).toEqual({
      exception: { tone: "bad", short: "models.fitShort.no", full: { text: "Not enough memory." } }, parts: [],
    });
    expect(statusOf({ kind: "fit", fit: "fits_with_offload", fitText: null, compat }).exception).toEqual({
      tone: "warn", short: "models.compatShort.wontRun", full: { text: compat.text },
    });
    expect(statusOf({ kind: "fit", fit: "no_card", fitText: null, compat: { ...compat, state: "not_supported" } }).exception?.short)
      .toBe("models.compatShort.notSupported");
  });

  it("does not show a file count or use the pick's reason for another quant", () => {
    const other = { ...variant, quant: "Q8", picked: false, installed: false, fit: "fits_with_offload" } as const;
    const selected = { ...family, variants: [variant, other] };
    expect(statusOf({ kind: "family", family: selected, wanted: wantedOf(selected, other.quant) })).toEqual({
      exception: { tone: "warn", short: "models.fitShort.offload", full: { key: "models.fit.offload" } },
      parts: [{ kind: "quant", value: "Q8" }, { kind: "size", bytes: other.bytes }],
    });
  });

  it("uses only fit and count for a family without variants, or says no files are listed", () => {
    const unquantised = { ...family, variants: [] };
    expect(statusOf({ kind: "family", family: unquantised, wanted: wantedOf(unquantised, null) }).parts).toEqual([
      { kind: "label", key: "models.fitShort.fits" }, { kind: "label", key: "models.families.installed" },
    ]);
    const empty = { ...unquantised, files: [], files_total: 0, files_on_disk: 0 };
    expect(statusOf({ kind: "family", family: empty, wanted: wantedOf(empty, null) }).parts).toEqual([
      { kind: "label", key: "models.families.noFilesShort" },
    ]);
  });

  it("introduces a recommended set with a neutral starred label", () => {
    expect(statusOf({ kind: "set", set: recommended }).parts).toEqual([
      { kind: "label", key: "models.families.recommended", starred: true },
      { kind: "label", key: "models.fitShort.fits" }, { kind: "files", done: 0, total: 1 },
    ]);
    expect(statusOf({ kind: "set", set: { ...recommended, fit: "no_card" } }).exception?.full).toEqual({ key: "models.fit.noCard" });
  });
});

describe("catalogue copy", () => {
  it.each([
    ["unreachable", "failedNet"], ["unsigned", "failedForeign"], ["signature_mismatch", "failedForeign"],
    ["other_product", "failedForeign"], ["bad_document", "failedBroken"], ["not_published", "checkedNothing"],
  ])("renders %s without the raw code or detail", (code, key) => {
    expect(catalogueLine({ ...overview, refused: { code, detail: "internal details" } }, null, now, lang)).toEqual({
      lead: { key: "models.families.dated", args: { date: "23 Nov" } },
      tail: { key: `models.families.${key}`, args: { when: "14:05" } }, warn: null,
    });
  });

  it.each([["schema_version", "newer"], ["not_kept", "notKept"]])("uses a separate warning for %s", (code, warn) => {
    expect(catalogueLine({ ...overview, refused: { code, detail: "" } }, null, now, lang)).toMatchObject({ tail: null, warn });
  });

  it("says updated only for a new manual result and formats earlier checks as dates", () => {
    expect(catalogueLine(overview, "newer", now, lang).tail).toEqual({ key: "models.families.checkedNew", args: { when: "14:05" } });
    const tomorrow = new Date(2026, 11, 3);
    for (const result of ["same", "older", null] as const) {
      expect(catalogueLine(overview, result, tomorrow, lang).tail).toEqual({ key: "models.families.checkedNothing", args: { when: "2 Dec" } });
    }
    expect(catalogueLine({ ...overview, updated: "2025-11-23" }, null, now, lang).lead.args).toEqual({ date: "23 Nov 2025" });
  });

  it("does not invent a check time and still explains offline mode", () => {
    const unchecked = { ...overview, updated: null, checked_at: null, refused: { code: "unreachable", detail: "" } };
    expect(catalogueLine(unchecked, null, now, lang)).toEqual({ lead: { key: "models.families.shipped" }, tail: null, warn: null });
    expect(catalogueLine({ ...unchecked, origin: "fetched" }, null, now, lang).lead.key).toBe("models.families.undated");
    expect(catalogueLine({ ...unchecked, offline: true }, null, now, lang).tail).toEqual({ key: "models.families.offlineTail" });
  });
});

const initial = useFamilies.getInitialState();
afterEach(() => {
  useFamilies.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the previous catalogue copy available until a manual refresh settles", async () => {
  const next = { ...overview, checked_at: checked.getTime() / 1000 + 30 };
  useFamilies.setState({ overview, refreshed: "older", load: async () => {
    useFamilies.setState({ overview: next });
    expect(useFamilies.getState()).toMatchObject({ catalogueBeforeRefresh: overview, refreshed: "older", refreshing: true });
  } });
  vi.spyOn(familiesApi, "refresh").mockResolvedValue({ taken: "newer", revision: 2 });
  await useFamilies.getState().refresh();
  expect(useFamilies.getState()).toMatchObject({ overview: next, catalogueBeforeRefresh: null, refreshed: "newer", refreshing: false });
});

it("shows a refused catalogue as quiet status and puts tone only on icons", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
  await i18n.changeLanguage("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const unsupported = { ...family, compat: { state: "not_supported", reason: "engine", text: "This engine does not support the model." } } as const;
  useFamilies.setState({
    overview: { ...overview, families: [unsupported], refused: { code: "unreachable", detail: "internal details" } },
    phase: "ready", load: vi.fn().mockResolvedValue(undefined),
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () => root.render(createElement(FamilyBlock)));
    const card = host.querySelector<HTMLElement>("[data-family]");
    const summary = card?.querySelector(".fm-status-line");
    const reason = card?.querySelector(".fm-status .md-quiet");
    const icons = Array.from(host.querySelectorAll(".tone-warn, .tone-bad"));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('.fm-catalogue-line[role="status"]')?.textContent).toContain("the site did not respond");
    expect(host.textContent).not.toContain("unreachable");
    expect(summary?.textContent).toContain("not supported");
    expect(reason?.textContent).toBe(unsupported.compat.text);
    expect(icons).toHaveLength(1);
    expect(icons.every((icon) => icon.tagName.toLowerCase() === "svg" && icon.getAttribute("aria-hidden") === "true")).toBe(true);
    expect(host.querySelector(".fm-status-line.good, .fm-status-line.bad, .fm-status-line.warn")).toBeNull();
    const css = readFileSync(new NodeURL("../src/components/models/families.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.fm-status-line\s*\{[^}]*color: var\(--color-muted\)/);

    await act(async () => card?.querySelector<HTMLButtonElement>(".fm-open")?.click());
    expect(card?.querySelector(".fm-status .md-quiet")).toBeNull();
    expect(card?.querySelector(".fm-detail .fm-reason")?.textContent).toBe(unsupported.compat.text);

    const fitText = "There is too little card memory for Q4.";
    const tooLarge = {
      ...unsupported,
      variants: [{ ...variant, fit: "does_not_fit" }],
      pick: { ...family.pick!, fit: "does_not_fit", text: fitText },
    } satisfies FamilyView;
    await act(async () => useFamilies.setState({ overview: { ...overview, families: [tooLarge] } }));
    expect(summary?.textContent).toContain("does not fit this card");
    expect(summary?.textContent).not.toContain("not supported");
    expect(summary?.querySelectorAll("svg.tone-bad")).toHaveLength(1);
    const details = [...card!.querySelectorAll(".fm-detail .fm-reason")].map((line) => line.textContent);
    expect(details).toEqual([fitText, tooLarge.compat.text]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps sibling modifications outside install sets without silently expanding the install plan", () => {
  const sets = ["flux3-klein", "krea2-turbo", "ideogram4", "ideogram4-6"]
    .map(id => ({ ...recommended, id, name: id, families: [id] }));
  const families = [...sets.map(set => set.id), "flux3-klein-base", "krea2-raw", "future"]
    .map(id => ({ ...family, id, name: id }));
  const grouped = baseGroups({ ...overview, sets, families });
  expect(grouped.map(group => group.versions.map(v => v.id))).toEqual([
    ["flux3-klein", "flux3-klein-base"], ["krea2-turbo", "krea2-raw"], ["ideogram4"], ["ideogram4-6"], ["future"],
  ]);
  expect(sets[0].families).toEqual(["flux3-klein"]);
  expect(sets[1].families).toEqual(["krea2-turbo"]);
  expect(grouped[2].sets).toEqual([sets[2]]);
  expect(grouped[3].sets).toEqual([sets[3]]);
});

it("distinguishes a partial quant from an installed one and includes auxiliary parts only once", () => {
  const extra = { ...file, id: "extra" };
  const incomplete = { ...variant, installed: false, files: [file, { ...extra, presence: "missing" as const }] };
  const model = { ...family, variants: [incomplete], optional_files: [extra], complete: false };
  expect(partialQuant(incomplete)).toBe(true);
  expect(partialQuant(variant)).toBe(false);
  expect(allVersionFiles(model).map(part => part.id)).toEqual(["weights", "extra"]);
});

it.each(["access", "original_access"] as const)("preserves the question for restricted %s", async key => {
  const install = vi.spyOn(familiesApi, "install");
  const missing: PartFile = { ...file, presence: "missing" };
  const gated: FamilyView = { ...family, [key]: "on_request", files: [missing], missing: [missing], complete: false };
  useFamilies.setState({ overview: { ...overview, families: [gated] } });
  await downloadBase({ family: family.id });
  expect(useFamilies.getState().asking?.ask).toEqual({ family: family.id });
  expect(install).not.toHaveBeenCalled();
});

it("switches family, version and quant directly and starts just that quant on one click", async () => {
  const notice = vi.spyOn(notices, "notify").mockImplementation(() => {});
  const install = vi.spyOn(familiesApi, "install").mockResolvedValue({
    download: {}, ids: ["q8"], bytes: 803, free_bytes: null, outdated: { files: [], text: null },
    unrecognised: { files: [], text: null }, wont_run: [],
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  const q8File: PartFile = { ...file, id: "q8", quant: "Q8", bytes: 803, presence: "missing" };
  const q8: Variant = { ...variant, quant: "Q8", format: "q8", bytes: q8File.bytes, installed: false, picked: false, files: [q8File] };
  const turbo = { ...family, id: "krea2-turbo", name: "Krea Turbo" };
  const raw = { ...family, id: "krea2-raw", name: "Krea Raw", variants: [variant, q8] };
  const set = { ...recommended, id: turbo.id, name: turbo.name, recommended: false, families: [turbo.id] };
  useFamilies.setState({
    overview: { ...overview, families: [family, turbo, raw], sets: [set, recommended] },
    phase: "ready", load: vi.fn().mockResolvedValue(undefined),
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const click = async (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    await act(async () => root.render(createElement(FamilyBlock)));
    expect(host.querySelectorAll("[data-family]")).toHaveLength(1);
    expect(host.querySelector("[data-family]")?.getAttribute("data-family")).toBe(family.id);
    await click('[data-set-card="krea2-turbo"]');
    await click('[data-version="krea2-raw"]');
    const radios = host.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    expect(radios).toHaveLength(2);
    expect(radios[1].textContent).toContain("Q8");
    await act(async () => {
      radios[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(radios[1]);
    expect(radios[1].getAttribute("aria-checked")).toBe("true");
    expect(useFamilies.getState().asking).toBeNull();
    await click('[data-family="krea2-raw"] .md-btn.main');
    expect(install).toHaveBeenCalledExactlyOnceWith({ family: raw.id, quant: q8.quant });
    expect(useFamilies.getState().asking).toBeNull();
    expect(useFamilies.getState().last?.consent).toMatchObject({ ask: { family: raw.id, quant: q8.quant }, bytes: 803, exact: false });
    await act(async () => root.render(createElement(FamilyBlock, { query: "raw Q8" })));
    expect(host.querySelectorAll("[data-set-card]")).toHaveLength(1);
    expect(host.querySelector("[data-family]")?.getAttribute("data-family")).toBe(raw.id);
    await act(async () => root.render(createElement(InstallTrouble)));
    expect(host.textContent).toBe("");
    await act(async () => root.render(createElement(InstallTrouble)));
    expect(notice).toHaveBeenCalledExactlyOnceWith(i18n.t("models.families.started", { name: raw.name }), "success");
    const last = useFamilies.getState().last!;
    await act(async () => { useFamilies.setState({ last: { ...last, answer: { ...last.answer, outdated: { files: ["q8"], text: "Obsolete file" } } } }); });
    expect(host.textContent).toContain("Obsolete file");
    expect(host.textContent).toContain(i18n.t("models.families.update"));
    expect(notice).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("offers re-download, import and removal of installed or partial weights only after expanding files", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  const other: PartFile = { ...file, id: "extra", name: "Other", presence: "missing", quant: "Q8" };
  const identity: PartFile = { ...other, required: false, id: "identity", name: "Identity Edit", role: "lora" };
  const version = { ...family, optional_files: [identity], variants: [variant, { ...variant, quant: "Q8", picked: false, installed: false, files: [other] }] };
  const start = vi.fn();
  const install = {
    downloading: false, start, status: {
      active: null, components: [file, other].map(item => ({
        ...item, size: item.bytes, delivery: "download", installed: item.id === file.id, bytesOnDisk: item.id === file.id ? item.bytes : 50,
      })),
    },
  } as unknown as ModelInstall;
  useFamilies.setState({ overview: { ...overview, families: [version] }, phase: "ready", load: vi.fn().mockResolvedValue(undefined) });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const labels = (name: string) => [...host.querySelectorAll('[role="group"]')].find(el => el.getAttribute("aria-label") === name)
    ?.querySelectorAll("button");
  try {
    await act(async () => root.render(createElement(FamilyBlock, { tools: { install, changed: vi.fn() } })));
    expect(labels(file.name)).toBeUndefined();
    await act(async () => host.querySelector<HTMLButtonElement>(".fm-open")!.click());
    expect(Array.from(labels(file.name) ?? [], button => button.getAttribute("aria-label"))).toEqual([
      i18n.t("downloads.remove"), i18n.t("settings.browseFolder"), i18n.t("settings.redownload"),
    ]);
    const next = host.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1];
    expect(next.textContent).toContain(i18n.t("models.baseCatalog.partial"));
    await act(async () => next.click());
    expect(Array.from(labels(other.name) ?? [], button => button.getAttribute("aria-label"))).toEqual([
      i18n.t("downloads.remove"), i18n.t("settings.browseFolder"), i18n.t("setup.downloadOne"),
    ]);
    expect(start).not.toHaveBeenCalled();
    expect(useFamilies.getState().asking).toBeNull();
    const optional = host.querySelector<HTMLUListElement>("ul.fm-files[aria-label]");
    expect(optional?.getAttribute("aria-label")).toBe(i18n.t("create.parts.diagnosisOptional"));
    expect(optional?.textContent).toContain(identity.name);
    expect(optional?.closest("details:not([open])")).toBeNull();
    await act(async () => optional!.querySelector("button")!.click());
    expect(useFamilies.getState().asking?.ask).toEqual({ family: family.id, only: [identity.id] });
    expect(start).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("refreshes community picks in place, separately from the base and without remote previews offline", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useFamilies.setState({ overview, phase: "ready", load: vi.fn().mockResolvedValue(undefined) });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const click = async (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    await act(async () => root.render(createElement(FamilyBlock)));
    expect(host.querySelector(".fm-community")).toBeNull();
    const featured = Array.from({ length: 8 }, (_, i) => ({
      id: String(i), version: "1", name: "Pick " + i, downloads: 100, likes: 10,
      thumbnail: "https://image.civitai.com/test.jpeg",
    }));
    const edition = { repo: "studio/base", weights: [], billions: 3, published: "2026-10-01", featured };
    const mod = { ...family, id: "mod", name: "Custom", edition: { ...edition, community: true } };
    const next = { ...overview, revision: 2, families: [{ ...family, edition }, mod],
      sets: [{ ...recommended, families: [family.id, mod.id] }] };
    await act(async () => useFamilies.setState({ overview: next }));
    expect(host.querySelector('[data-version="mod"]')).toBeNull();
    expect(host.querySelectorAll(".fm-community button")).toHaveLength(6);
    expect(host.querySelectorAll(".fm-community img")).toHaveLength(5);
    await click(".fm-more");
    expect(host.querySelectorAll(".fm-community button")).toHaveLength(9);
    await click('[data-community="mod"]');
    expect(host.querySelector('[data-family="mod"]')).not.toBeNull();
    expect(host.querySelector('[data-family="family"]')).not.toBeNull();
    await act(async () => useFamilies.setState({ overview: { ...next, offline: true } }));
    expect(host.querySelectorAll(".fm-community img")).toHaveLength(0);
    expect(host.querySelectorAll(".fm-community button")).toHaveLength(9);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
