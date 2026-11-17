import { describe, expect, it } from "vitest";
import type { TaskView } from "../src/components/create/createStore";
import { branchedFrom, branchesOf, LIVE, promptsOf, stepHistory } from "../src/components/create/promptHistory";

const task = (id: string, prompt: string, work: string, source: string | null = null): TaskView => ({
  id, prompt, model: "m", operation: "create", source,
  units: [{
    jobId: null, index: 0, seed: 1, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0,
    work, size: { width: 1, height: 1 }, error: null, refusal: {},
  }],
});
const feed = [task("t3", "a lake at dusk", "w3", "w1"), task("t2", "a river", "w2"), task("t1", "a lake", "w1"), task("t0", "a river", "w0")];

describe("the prompt history of the feed", () => {
  it("lists each prompt once, newest first", () => {
    expect(promptsOf(feed)).toEqual(["a lake at dusk", "a river", "a lake"]);
  });
  it("finds the prompt a picture was branched from, and the branches of a prompt", () => {
    expect(branchedFrom(feed, "a lake at dusk")).toBe("a lake");
    expect(branchedFrom(feed, "a lake")).toBeNull();
    expect(branchesOf(feed, "a lake")).toEqual(["a lake at dusk"]);
  });
  it("steps older and newer and brings the draft back", () => {
    const entries = promptsOf(feed);
    const first = stepHistory(entries, LIVE, "my draft", "older");
    expect(first?.text).toBe("a lake at dusk");
    const second = stepHistory(entries, first!.state, first!.text, "older");
    expect(second?.text).toBe("a river");
    const back = stepHistory(entries, second!.state, second!.text, "newer");
    expect(back?.text).toBe("a lake at dusk");
    expect(stepHistory(entries, back!.state, back!.text, "newer")?.text).toBe("my draft");
  });
  it("stops at the ends", () => {
    const entries = ["x"];
    expect(stepHistory(entries, LIVE, "", "newer")).toBeNull();
    const one = stepHistory(entries, LIVE, "", "older")!;
    expect(stepHistory(entries, one.state, one.text, "older")).toBeNull();
  });
  it("treats a text edited after a step as a new draft and keeps the entry it came from", () => {
    const entries = promptsOf(feed);
    const one = stepHistory(entries, LIVE, "", "older")!;
    const next = stepHistory(entries, one.state, `${one.text}, in fog`, "older")!;
    expect(next.state.draft).toBe("a lake at dusk, in fog");
    expect(next.text).toBe("a lake at dusk");
    expect(entries).toContain("a lake at dusk");
  });
});
