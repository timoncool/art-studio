import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, ArtError } from "../src/lib/art";
import { useVariants } from "../src/components/create/prompt/variantsStore";
import { problemsOf } from "../src/components/create/sections";

vi.mock("../src/lib/art", async (original) => {
  const real = await original<typeof import("../src/lib/art")>();
  return { ...real, art: { ...real.art, variants: vi.fn() } };
});

const answer = (total: number, capped = false) => ({ total, capped, variants: [{ n: 1, prompt: "a red kite" }, { n: 2, prompt: "a blue kite" }] });

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(art.variants).mockReset();
  useVariants.setState({ asked: null, phase: "idle", total: 1, capped: false, list: [], fault: null, open: false, mode: "all", shown: 20 });
});
afterEach(() => vi.useRealTimers());

describe("the variants of the prompt", () => {
  it("does not ask for a text with no syntax and no styles", async () => {
    useVariants.getState().check({ prompt: "a red kite", styles: [] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(art.variants).not.toHaveBeenCalled();
    expect(useVariants.getState()).toMatchObject({ phase: "idle", total: 1 });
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

  it("forgets the answer when the text stops needing one", async () => {
    vi.mocked(art.variants).mockResolvedValue(answer(4));
    useVariants.getState().check({ prompt: "a {red|blue} kite" });
    await vi.advanceTimersByTimeAsync(1000);
    useVariants.getState().check(null);
    expect(useVariants.getState()).toMatchObject({ phase: "idle", total: 1, fault: null });
  });
});
