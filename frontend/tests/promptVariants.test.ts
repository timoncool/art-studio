import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, ArtError } from "../src/lib/art";
import { launchPlanOf, useVariants } from "../src/components/create/prompt/variantsStore";
import { contributed, problemsOf } from "../src/components/create/sections";
import { useReferences } from "../src/components/create/sections/references/store";
import type { ModelCard } from "../src/lib/art";

const model = { id: "m1" } as ModelCard;

vi.mock("../src/lib/art", async (original) => {
  const real = await original<typeof import("../src/lib/art")>();
  return { ...real, art: { ...real.art, variants: vi.fn() } };
});

const answer = (total: number, capped = false) => ({ total, capped, variants: [{ n: 1, prompt: "a red kite" }, { n: 2, prompt: "a blue kite" }] });

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(art.variants).mockReset();
  useVariants.setState({ asked: null, phase: "idle", total: 1, capped: false, list: [], fault: null, failure: null, open: false, mode: "all", launch: "random", shown: 20 });
});
afterEach(() => vi.useRealTimers());

describe("the list of variants beside a style with choices of its own", () => {
  it("counts the list by the typed text and keeps the styled total apart", async () => {
    vi.mocked(art.variants).mockImplementation(async (ask) => (ask.styles ? answer(6) : answer(2)));
    useVariants.setState({ open: true });
    useVariants.getState().check({ prompt: "a {red|blue} kite", styles: ["ink"] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(useVariants.getState()).toMatchObject({ phase: "ready", total: 6, listTotal: 2, list: [{ n: 1 }, { n: 2 }] });
  });
});

describe("the variants of the prompt", () => {
  it("does not ask when the prompt and Avoid have no syntax and there are no styles", async () => {
    useVariants.getState().check({ prompt: "a red kite", negative: "blur", styles: [] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(art.variants).not.toHaveBeenCalled();
    expect(useVariants.getState()).toMatchObject({ phase: "idle", total: 1 });
  });

  it("counts choices only in Avoid and plans an all-combinations launch with the panel closed", async () => {
    vi.mocked(art.variants).mockResolvedValue(answer(2));
    useVariants.getState().setLaunch("all");
    const ask = { prompt: "a red kite", negative: "{blur|noise}" };
    useVariants.getState().check(ask);
    expect(useVariants.getState()).toMatchObject({ open: false, phase: "loading" });
    expect(launchPlanOf(useVariants.getState(), ask.prompt)).toBeNull();

    await vi.advanceTimersByTimeAsync(1000);
    expect(art.variants).toHaveBeenCalledExactlyOnceWith({ ...ask, mode: "all", first: 1 });
    expect(useVariants.getState()).toMatchObject({ open: false, phase: "ready", total: 2, fault: null });
    expect(launchPlanOf(useVariants.getState(), ask.prompt)).toEqual({ ways: "all", pictures: 2 });
  });

  it("counts after a pause in typing and asks once for a burst of changes", async () => {
    vi.mocked(art.variants).mockResolvedValue(answer(4));
    useVariants.getState().check({ prompt: "a {red|blue} kite", styles: [] });
    useVariants.getState().check({ prompt: "a {red|blue|green|pink} kite", styles: [] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(art.variants).toHaveBeenCalledTimes(1);
    expect(art.variants).toHaveBeenCalledWith(expect.objectContaining({ prompt: "a {red|blue|green|pink} kite", mode: "all", first: 1 }));
    expect(useVariants.getState()).toMatchObject({ phase: "ready", total: 4, capped: false, fault: null });
  });

  it("keeps the position of a grammar error so the field can mark it, and blocks the launch with the words", async () => {
    vi.mocked(art.variants).mockRejectedValue(new ArtError("prompt_unclosed", "The brace opened at line 1, column 3 is not closed.", {}, { position: 2, line: 1, column: 3 }));
    useVariants.getState().check({ prompt: "a {red|blue", styles: [] });
    await vi.advanceTimersByTimeAsync(1000);
    const { fault, phase } = useVariants.getState();
    expect(phase).toBe("error");
    expect(fault).toMatchObject({ code: "prompt_unclosed", position: 2, line: 1, column: 3 });
    const found = problemsOf(undefined).find((one) => one.id === "prompt.syntax");
    expect(found).toMatchObject({ blocks: true, words: { key: "prompts.problem.syntax" } });
  });

  it("lists the typed text alone when the panel is open and counts it with its styles", async () => {
    vi.mocked(art.variants).mockResolvedValue(answer(2));
    useVariants.getState().check({ prompt: "a {red|blue} kite", styles: ["ink"] });
    useVariants.getState().setOpen(true);
    await vi.advanceTimersByTimeAsync(1000);
    const calls = vi.mocked(art.variants).mock.calls.map(([ask]) => ask);
    expect(calls.some((ask) => ask.styles?.[0] === "ink" && ask.first === 1)).toBe(true);
    expect(calls.some((ask) => ask.styles === undefined && ask.first === 20)).toBe(true);
    expect(useVariants.getState().list).toHaveLength(2);
  });

  it("asks for a random draw with a seed in the random mode", async () => {
    vi.mocked(art.variants).mockResolvedValue(answer(2));
    useVariants.getState().check({ prompt: "a {red|blue} kite" });
    useVariants.getState().setOpen(true);
    useVariants.getState().setMode("random");
    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.mocked(art.variants).mock.calls.at(-1)?.[0]).toMatchObject({ mode: "random", count: 20 });
    expect(vi.mocked(art.variants).mock.calls.at(-1)?.[0].seed).toBeTypeOf("number");
  });

  it("does not block the launch when the ask itself fails, and asks again on retry", async () => {
    vi.mocked(art.variants).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    useVariants.getState().check({ prompt: "a {red|blue} kite" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(useVariants.getState()).toMatchObject({ phase: "error", fault: null, failure: { detail: "Failed to fetch" } });
    const found = problemsOf(undefined);
    expect(found.find((one) => one.id === "prompt.syntax")).toBeUndefined();
    expect(found.find((one) => one.id === "prompt.unchecked")).toMatchObject({ blocks: false, words: { key: "prompts.problem.unchecked" } });
    vi.mocked(art.variants).mockResolvedValue(answer(2));
    found.find((one) => one.id === "prompt.unchecked")?.fix?.run();
    await vi.advanceTimersByTimeAsync(10);
    expect(useVariants.getState()).toMatchObject({ phase: "ready", total: 2, failure: null });
  });

  it("does not take an unknown model or a failing program for a fault of the text", async () => {
    vi.mocked(art.variants).mockRejectedValue(new ArtError("unknown_model", "no such model", {}));
    useVariants.getState().check({ prompt: "a {red|blue} kite", model: "gone" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(useVariants.getState()).toMatchObject({ fault: null, failure: { code: "unknown_model" } });
    expect(problemsOf(undefined).some((one) => one.blocks && one.id.startsWith("prompt."))).toBe(false);
  });

  it("blocks a syntax fault only in Avoid with the panel closed, with no place in the prompt", async () => {
    const unclosed = new ArtError("prompt_unclosed", "The brace is not closed", {}, { position: 8, line: 1, column: 9 });
    vi.mocked(art.variants).mockImplementation(async (ask) => {
      if (ask.negative) throw unclosed;
      return answer(1);
    });
    useVariants.getState().check({ prompt: "a red kite", negative: "blurry, {bad" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(useVariants.getState()).toMatchObject({ open: false, phase: "error" });
    expect(useVariants.getState().fault).toMatchObject({ code: "prompt_unclosed", field: "negative", position: null, line: null });
    expect(problemsOf(undefined).find((one) => one.id === "prompt.syntax")).toMatchObject({
      blocks: true,
      words: { key: "prompts.problem.syntaxNegative", values: { detail: unclosed.message } },
    });
  });

  it("puts a fault of a style in the style, and keeps the place of a fault that is in the prompt itself", async () => {
    const unclosed = new ArtError("prompt_unclosed", "The brace is not closed", {}, { position: 7, line: 1, column: 8 });
    vi.mocked(art.variants).mockImplementation(async (ask) => {
      if ((ask.styles ?? []).length > 0) throw unclosed;
      return answer(2);
    });
    useVariants.getState().check({ prompt: "a {red|blue} kite", styles: ["ink"] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(useVariants.getState().fault).toMatchObject({ field: "style", position: null });
    vi.mocked(art.variants).mockReset();
    vi.mocked(art.variants).mockRejectedValue(unclosed);
    useVariants.getState().check({ prompt: "a {red|blue kite", negative: "blurry", styles: ["ink"] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(useVariants.getState().fault).toMatchObject({ field: "prompt", position: 7, line: 1, column: 8 });
  });

  it("makes a picture for every way when the launch is set to all combinations, and leaves random as it is", async () => {
    vi.mocked(art.variants).mockResolvedValue(answer(4));
    useVariants.getState().check({ prompt: "a {red|blue|green|pink} kite" });
    await vi.advanceTimersByTimeAsync(1000);
    const base = { model: "m1", prompt: "a {red|blue|green|pink} kite", count: 2 };
    expect(contributed(base, model)).toEqual(base);
    useVariants.getState().setLaunch("all");
    expect(contributed(base, model)).toEqual({ ...base, variants: "all", count: 4 });
    expect(launchPlanOf(useVariants.getState())).toEqual({ ways: "all", pictures: 4 });
    useVariants.getState().check(null);
    expect(launchPlanOf(useVariants.getState())).toBeNull();
    expect(contributed(base, model)).toEqual(base);
  });

  it("does not count from the old answer while the changed text waits for its own, and blocks the launch meanwhile", async () => {
    vi.mocked(art.variants).mockResolvedValue(answer(4));
    useVariants.getState().setLaunch("all");
    useVariants.getState().check({ prompt: "a {red|blue|green|pink} kite" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(launchPlanOf(useVariants.getState())).toEqual({ ways: "all", pictures: 4 });
    vi.mocked(art.variants).mockResolvedValue(answer(6));
    useVariants.getState().check({ prompt: "a {red|blue|green|pink|gold|black} kite" });
    const base = { model: "m1", prompt: "a {red|blue|green|pink|gold|black} kite", count: 2 };
    expect(useVariants.getState().phase).toBe("loading");
    expect(contributed(base, model)).toEqual(base);
    expect(problemsOf(undefined).find((one) => one.id === "prompt.counting")).toMatchObject({ blocks: true, words: { key: "prompts.variants.loading" } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(contributed(base, model)).toEqual({ ...base, variants: "all", count: 6 });
    expect(problemsOf(undefined).some((one) => one.id === "prompt.counting")).toBe(false);
  });

  it("drops an answer still in flight for the old text when the text changes", async () => {
    let finish: (value: ReturnType<typeof answer>) => void = () => {};
    vi.mocked(art.variants).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    useVariants.getState().setLaunch("all");
    useVariants.getState().check({ prompt: "a {red|blue|green} kite" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(art.variants).toHaveBeenCalledTimes(1);
    useVariants.getState().check({ prompt: "a {red|blue|green|pink} kite" });
    finish(answer(3));
    await vi.advanceTimersByTimeAsync(10);
    expect(useVariants.getState()).toMatchObject({ phase: "loading", fault: null });
    expect(launchPlanOf(useVariants.getState())).toBeNull();
    vi.mocked(art.variants).mockResolvedValue(answer(4));
    await vi.advanceTimersByTimeAsync(1000);
    expect(useVariants.getState()).toMatchObject({ phase: "ready", total: 4 });
  });

  it("blocks an all-combinations launch whose text could not be checked, and not a random one", async () => {
    vi.mocked(art.variants).mockRejectedValue(new TypeError("Failed to fetch"));
    useVariants.getState().check({ prompt: "a {red|blue} kite" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(problemsOf(undefined).find((one) => one.id === "prompt.unchecked")?.blocks).toBe(false);
    useVariants.getState().setLaunch("all");
    expect(problemsOf(undefined).find((one) => one.id === "prompt.unchecked")?.blocks).toBe(true);
  });

  it("leaves a recipe of other words alone: its count is not the count of the text in the field", async () => {
    vi.mocked(art.variants).mockResolvedValue(answer(4));
    useVariants.getState().setLaunch("all");
    useVariants.getState().check({ prompt: "a {red|blue|green|pink} kite  // note" });
    await vi.advanceTimersByTimeAsync(1000);
    const other = { model: "m1", prompt: "a lake", count: 1 };
    expect(contributed(other, model)).toEqual(other);
    const typed = { model: "m1", prompt: "a {red|blue|green|pink} kite", count: 1 };
    expect(contributed(typed, model)).toEqual({ ...typed, variants: "all", count: 4 });
  });

  it("stops an all-combinations launch that would make more pictures than one launch can", async () => {
    vi.mocked(art.variants).mockResolvedValue(answer(100));
    useVariants.getState().check({ prompt: "{a|b} {c|d} {e|f}" });
    useVariants.getState().setLaunch("all");
    await vi.advanceTimersByTimeAsync(1000);
    const found = problemsOf(undefined).find((one) => one.id === "prompt.tooMany");
    expect(found).toMatchObject({ blocks: true, words: { key: "prompts.problem.tooMany", values: { total: 100, max: 64 } } });
    found?.fix?.run();
    expect(useVariants.getState().launch).toBe("random");
    expect(problemsOf(undefined).some((one) => one.id === "prompt.tooMany")).toBe(false);
  });

  it("forgets the answer when the text stops needing one", async () => {
    vi.mocked(art.variants).mockResolvedValue(answer(4));
    useVariants.getState().check({ prompt: "a {red|blue} kite" });
    await vi.advanceTimersByTimeAsync(1000);
    useVariants.getState().check(null);
    expect(useVariants.getState()).toMatchObject({ phase: "idle", total: 1, fault: null });
  });

  it("keeps the all-combinations plan when a reference rewrites the @N of the recipe's prompt", async () => {
    vi.mocked(art.variants).mockResolvedValue(answer(3));
    useVariants.getState().setLaunch("all");
    useVariants.getState().check({ prompt: "@1 wearing a {red|blue|green} hat" });
    await vi.advanceTimersByTimeAsync(1000);
    useReferences.setState({
      slots: [{ id: "a", source: { work: "w-a" }, width: 1000, height: 1000, enabled: true, meaning: "none", crop: null, pad: null, offer: false, sent: { state: "ready", ref: { work: "w-a" } } }],
    });
    const made = contributed({ model: "m1", prompt: "@1 wearing a {red|blue|green} hat", count: 1 }, model);
    useReferences.setState({ slots: [] });
    expect(made.prompt).not.toContain("@1");
    expect(made).toMatchObject({ variants: "all", count: 3 });
  });
});
