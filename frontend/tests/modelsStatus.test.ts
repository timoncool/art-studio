import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import FamilyBlock from "../src/components/models/FamilyBlock";
import { catalogueLine, statusOf, wantedOf } from "../src/components/models/familiesLogic";
import { useFamilies } from "../src/components/models/familiesStore";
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
