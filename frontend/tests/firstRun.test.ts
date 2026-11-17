import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stageOf } from "../src/lib/firstRunStage";
import { downloadPlan, howInstalled } from "../src/lib/firstRunPlan";
import type { FirstRunReport } from "../src/lib/api";

const source = (file: string) => readFileSync(join(import.meta.dirname, "..", "src", file), "utf8");

describe("the first run is shown until pictures can be made or the person left it", () => {
  it("shows it on a clean folder", () => {
    expect(stageOf({ ready: false, firstRun: { passed: false } })).toBe("setup");
  });
  it("opens the studio when what it needs is on disk", () => {
    expect(stageOf({ ready: true, firstRun: { passed: false } })).toBe("ready");
  });
  it("opens the studio for a person who went on without the models", () => {
    expect(stageOf({ ready: false, firstRun: { passed: true } })).toBe("ready");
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
  it("records the models of the person when they were there at the start or were imported", () => {
    expect(howInstalled(false, false)).toBe("installed");
    expect(howInstalled(true, false)).toBe("own_models");
    expect(howInstalled(false, true)).toBe("own_models");
  });
});

describe("nothing goes to the hub before the person ticks the box", () => {
  it("starts the statistics box of the first run unticked", () => {
    expect(source("components/setup/FirstRun.tsx")).toMatch(/\[statsOn, setStatsOn\] = useState\(false\)/);
  });
  it("records no statistics choice on the person's behalf when the window starts", () => {
    expect(source("App.tsx")).not.toContain("setTelemetry");
  });
  it("shows the box in Settings ticked only after the choice was recorded", () => {
    expect(source("components/settings/PrivacySection.tsx")).toContain("tel?.enabled && tel.acknowledged");
  });
});
