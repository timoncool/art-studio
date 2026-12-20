import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import DownloadProgress from "../src/components/DownloadProgress";
import { OPEN_SETTINGS_EVENT } from "../src/lib/settingsNav";
import en from "../src/locales/en.json";
import { stageOf } from "../src/lib/firstRunStage";
import { setSizes } from "../src/lib/families";
import { downloadPlan, firstRunModelTerms, howInstalled } from "../src/lib/firstRunPlan";
import { statsBoxValue, statsToRecord } from "../src/lib/studioHub";
import type { DownloadJob, FirstRunReport } from "../src/lib/api";

const source = (file: string) => readFileSync(join(import.meta.dirname, "..", "src", file), "utf8");

it("opens Network settings and can resume the same download after going offline", async () => {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const job: DownloadJob = {
    id: "job", ids: ["model"], status: "failed", phase: "download", errorCode: "offline",
    error: "raw server diagnostic", downloaded: 10, total: 20, speedBps: 0, waitingS: 0,
    parts: [], startedAt: 1, updatedAt: 2,
  };
  const onResume = vi.fn();
  const onSettings = vi.fn((event: Event) => (event as CustomEvent<string>).detail);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.addEventListener(OPEN_SETTINGS_EVENT, onSettings);
  try {
    await act(async () => root.render(createElement(I18nextProvider, { i18n },
      createElement(DownloadProgress, { job, onResume, onPause: vi.fn() }))));
    const button = (label: string) => Array.from(host.querySelectorAll("button"))
      .find((element) => element.textContent === label);
    expect(host.textContent).toContain(en.downloads.errOffline);
    expect(host.textContent).not.toContain(job.error);
    button(en.downloads.openNetworkSettings)?.click();
    expect(onSettings).toHaveReturnedWith("network");
    button(en.downloads.resume)?.click();
    expect(onResume).toHaveBeenCalledWith(job.ids);
  } finally {
    window.removeEventListener(OPEN_SETTINGS_EVENT, onSettings);
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

describe("the first run is shown until pictures can be made or the person left it", () => {
  it("shows it on a clean folder", () => {
    expect(stageOf({ ready: false, firstRun: { passed: false, waitsForExit: false } })).toBe("setup");
  });
  it("opens the studio when what it needs is on disk", () => {
    expect(stageOf({ ready: true, firstRun: { passed: false, waitsForExit: false } })).toBe("ready");
  });
  it("opens the studio for a person who went on without the models", () => {
    expect(stageOf({ ready: false, firstRun: { passed: true, waitsForExit: false } })).toBe("ready");
  });
  it("shows it on a computer that cannot run the least model, although nothing is required there", () => {
    expect(stageOf({ ready: true, firstRun: { passed: false, waitsForExit: true } })).toBe("setup");
  });
  it("lets a person who took one of its exits in", () => {
    expect(stageOf({ ready: true, firstRun: { passed: true, waitsForExit: false } })).toBe("ready");
  });
});

const report = (minimum: Partial<NonNullable<FirstRunReport["minimum"]>>): FirstRunReport => ({
  passed: false, how: null, low_memory: false, mode: "local", gpu: { name: "Card", vram_bytes: 24 * 2 ** 30 }, ram_bytes: 0, verdict: "ready", reason: "", exits: ["look_around"],
  recommended_set: null, free_bytes: null, sets: [],
  minimum: {
    set: "s", family: "least", name: "Least", quant: "q", fit: "fits", files: [{ id: "f1", name: "Model file", role: "diffusion", bytes: 10, presence: "missing", required: true }],
    builds: [{ id: "engine", name: "Build", bytes: 5, installed: false }], missing_bytes: 15, gated: true, models_ready: false, picture_family: "least", picture_name: "Least", ...minimum,
  },
});

describe("the download screen follows what is on disk", () => {
  it("lists the engine and the files of the least model, with where a neighbour gave them", () => {
    const plan = downloadPlan(report({}), "Engine", [{ id: "f1", takenFrom: "yue2" }]);
    expect(plan.rows.map((row) => [row.id, row.takenFrom])).toEqual([["engine", null], ["f1", "yue2"]]);
    expect(plan.rows[0].name).toBe("Engine: Build");
    expect([plan.missing, plan.family, plan.found]).toEqual([15, "least", null]);
  });
  it("lists the files of the model that was brought and names it when it is not the least one", () => {
    const brought = { id: "b1", name: "Brought file", role: "diffusion", bytes: 20, presence: "installed" as const, required: true };
    const plan = downloadPlan(report({ models_ready: true, picture_family: "brought", picture_name: "Brought", files: [brought], missing_bytes: 5 }), "Engine", []);
    expect(plan.rows.map((row) => [row.id, row.done])).toEqual([["engine", false], ["b1", true]]);
    expect([plan.missing, plan.family, plan.found]).toEqual([5, "brought", "Brought"]);
  });
  it("keeps the rows and the neighbour's label when the least model itself is whole", () => {
    const whole = { id: "f1", name: "Model file", role: "diffusion", bytes: 10, presence: "installed" as const, required: true };
    const plan = downloadPlan(report({ models_ready: true, files: [whole], missing_bytes: 0 }), "Engine", [{ id: "f1", takenFrom: "yue2" }]);
    expect(plan.rows.map((row) => [row.id, row.done, row.takenFrom])).toEqual([["engine", false, null], ["f1", true, "yue2"]]);
    expect(plan.found).toBeNull();
  });
  it("uses terms for the actual model when it still has files to fetch", () => {
    const terms = { id: "brought", name: "Brought", licence: { name: "Name", url: null }, access: "open", original_access: "on_request" } as const;
    expect(firstRunModelTerms(report({ models_ready: true, picture_family: "brought", model_terms: terms }).minimum)).toEqual(terms);
    expect(firstRunModelTerms(report({ model_terms: terms }).minimum)).toBeUndefined();
    expect(firstRunModelTerms(report({ picture_family: "brought", model_terms: terms, files: [] }).minimum)).toBeUndefined();
    expect(firstRunModelTerms(report({}).minimum)).toBeUndefined();
  });

  it("records the models of the person when they were there at the start or were imported", () => {
    expect(howInstalled(false, false)).toBe("installed");
    expect(howInstalled(true, false)).toBe("own_models");
    expect(howInstalled(false, true)).toBe("own_models");
  });
});

describe("the statistics box of the first run follows what is recorded", () => {
  const recorded = (acknowledged: boolean, enabled: boolean) => ({ enabled, acknowledged, disabledByEnv: false, install: null });
  it("preselects statistics on first setup without overriding an existing opt-out", () => {
    expect(statsBoxValue(recorded(false, true), null)).toBe(true);
    expect(statsBoxValue(recorded(false, false), null)).toBe(true);
    expect(statsBoxValue(recorded(true, false), null)).toBe(false);
    expect(statsBoxValue(recorded(false, true), false)).toBe(false);
    expect(statsToRecord(recorded(false, true), false)).toBe(false);
    expect(statsBoxValue(undefined, null)).toBe(false);
  });
  it("starts ticked for a person who ticked it before, so reopening the run does not take the tick away", () => {
    expect(statsBoxValue(recorded(true, true), null)).toBe(true);
    expect(statsToRecord(recorded(true, true), null)).toBeNull();
  });
  it("records the box only when the person changed it, or when nothing was ever answered", () => {
    expect(statsToRecord(recorded(true, true), false)).toBe(false);
    expect(statsToRecord(recorded(false, true), true)).toBe(true);
    expect(statsToRecord(recorded(false, true), null)).toBe(true);
    expect(statsToRecord(recorded(true, false), null)).toBeNull();
  });
  it("records nothing until the hub's state is known", () => {
    expect(statsToRecord(undefined, null)).toBeNull();
    expect(statsToRecord(undefined, true)).toBeNull();
  });
  it("records nothing while DO_NOT_TRACK or STUDIO_TELEMETRY=0 turn statistics off, and shows the box unticked", () => {
    const byEnv = { enabled: false, acknowledged: false, disabledByEnv: true, install: null };
    expect(statsToRecord(byEnv, true)).toBeNull();
    expect(statsToRecord(byEnv, null)).toBeNull();
    expect(statsBoxValue(byEnv, null)).toBe(false);
    const run = source("components/setup/FirstRun.tsx");
    expect(run).toContain("disabled={!hub || byEnv}");
    expect(run).toContain('byEnv ? t("hub.byEnv")');
  });
  it("records no statistics choice on the person's behalf when the window starts", () => {
    expect(source("App.tsx")).not.toContain("setTelemetry");
  });
  it("shows the configured default in Settings and distinguishes an unconfirmed choice", () => {
    const settings = source("components/settings/PrivacySection.tsx");
    expect(settings).toContain("checked={Boolean(tel?.enabled)}");
    expect(settings).toContain("tel?.enabled && !tel.acknowledged");
  });
});

describe("the first run records the statistics answer and the strip shows its errors", () => {
  it("records the box when Next goes to the download, before the mode is saved", () => {
    const run = source("components/setup/FirstRun.tsx");
    const next = run.slice(run.indexOf("const next = async"));
    expect(next.indexOf("await rememberStats()")).toBeGreaterThan(-1);
    expect(next.indexOf("await rememberStats()")).toBeLessThan(next.indexOf('firstRunMode("local")'));
  });
  it("keeps the screen on a failed look and offers Try again, and the way out when nothing was read yet", () => {
    const run = source("components/setup/FirstRun.tsx");
    expect(run).not.toMatch(/if \(lastError\) return/);
    expect(run).toContain("if (!report && lastError) return shell(null);");
    const banner = run.slice(run.indexOf("{lastError && ("), run.indexOf("{body}"));
    expect(banner).toContain("onClick={() => void loadReport()}");
    expect(banner).toContain('leave("look_around")');
  });
  it("shows an unreadable first-run record as the failed stage with its code", () => {
    const app = source("App.tsx");
    expect(app).toContain('setStage(unread ? "failed" : stageOf(s))');
    expect(app).toContain("(${unread.code})");
  });
  it("keeps polling after a failed look and shows the error with the strip", () => {
    const strip = source("components/shell/GettingStarted.tsx");
    expect(strip).toMatch(/setUnread\(e\.message\);\s*timer = window\.setTimeout\(look/);
    expect(strip).toContain("{unreadBanner}");
  });
});

describe("first-run set sizes", () => {
  it.each([
    [100, false, 100],
    [35, false, 35],
    [0, true, 0],
  ] as const)("keeps the total separate from %i missing bytes", (missing_bytes, complete, missing) => {
    expect(setSizes({ total_bytes: 100, missing_bytes, complete, unrecognised_text: null })).toEqual({ total: 100, missing, blockedText: null });
  });

  it("keeps the known download size from an older server without inventing the total", () => {
    expect(setSizes({ missing_bytes: 35, complete: false })).toEqual({ total: null, missing: 35 });
    expect(setSizes({ missing_bytes: 0, complete: true })).toEqual({ total: null, missing: null });
    expect(setSizes({ total_bytes: 100, missing_bytes: 0, complete: true })).toEqual({ total: 100, missing: null });
  });

  it("suppresses zero download for a blocked set but keeps bytes for other missing files", () => {
    const unrecognised_text = "Move or rename models/unknown.gguf to download the catalogue's file.";
    expect(setSizes({ total_bytes: 100, missing_bytes: 0, complete: true, unrecognised_text })).toEqual({ total: 100, missing: null, blockedText: unrecognised_text });
    expect(setSizes({ total_bytes: 100, missing_bytes: 35, complete: false, unrecognised_text })).toEqual({ total: 100, missing: 35, blockedText: unrecognised_text });
  });

  it("does not present an incomplete or unknown listing as zero download", () => {
    expect(setSizes({ total_bytes: null, missing_bytes: 0, complete: true, unrecognised_text: null })).toEqual({ total: null, missing: null, blockedText: null });
    expect(setSizes({ total_bytes: null, missing_bytes: 35, complete: false })).toEqual({ total: null, missing: null });
    expect(setSizes({ missing_bytes: 0, complete: false })).toEqual({ total: null, missing: null });
    expect(setSizes({ total_bytes: 100, missing_bytes: NaN, complete: false })).toEqual({ total: 100, missing: null });
    expect(setSizes({ total_bytes: 100, missing_bytes: 101, complete: false })).toEqual({ total: 100, missing: null });
  });
});
