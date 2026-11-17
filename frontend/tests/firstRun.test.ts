import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stageOf } from "../src/lib/firstRunStage";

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
