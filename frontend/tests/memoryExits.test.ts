import { describe, expect, it, vi } from "vitest";
import { api, type Selection } from "../src/lib/api";
import type { MemoryExit, MemoryProblem, ModelCard } from "../src/lib/art";
import { useCreate, type PlanLine } from "../src/components/create/createStore";
import { runMemoryExit } from "../src/components/create/useMemoryExit";
import { blocking, launchProblems, type Fixes, type LaunchState } from "../src/components/create/launch";
import { applyExit, exitTime, exitWords, memoryProblem, problemWords, whereWords, type ExitHands } from "../src/components/create/memoryExits";
import type { Words } from "../src/components/create/sections";
import { idleChoices, limitChoices, reserveSteps } from "../src/components/settings/memoryLogic";
import { loadedLine } from "../src/components/shell/memoryPinLogic";

const GIB = 1024 ** 3;

it("does not retry a previous picture after its memory setting request settles", async () => {
  let finish!: (selection: Selection) => void;
  const pending = new Promise<Selection>((resolve) => { finish = resolve; });
  const setSelection = vi.spyOn(api, "setSelection").mockReturnValueOnce(pending);
  const enqueue = vi.spyOn(useCreate.getState(), "enqueue").mockResolvedValue(true);
  const size = { width: 512, height: 512 };
  const again = { recipe: { model: "m", prompt: "old picture" }, size };
  const selection = new AbortController();
  try {
    const retry = runMemoryExit(toRam, again, selection.signal);
    expect(setSelection).toHaveBeenCalledWith("memory_mode", "ram");
    selection.abort();
    finish({ memory_mode: "ram" });
    await retry;
    expect(enqueue).not.toHaveBeenCalled();

    setSelection.mockResolvedValueOnce({ memory_mode: "ram" });
    await runMemoryExit(toRam, again, new AbortController().signal);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(again.recipe, size);
  } finally {
    setSelection.mockRestore();
    enqueue.mockRestore();
  }
});

const toRam: MemoryExit = { kind: "weights_to_ram", setting: { key: "memory_mode", value: "ram" }, seconds: 120, text: "" };
const quant = { kind: "smaller_quant", setting: { key: "quant.klein", value: "Q4_K_M" }, quant: { family: "klein", quant: "Q4_K_M", bytes: 3.9 * GIB, installed: false }, text: "" } satisfies MemoryExit;
const installedQuant: MemoryExit = { ...quant, quant: { ...quant.quant, installed: true } };
const size: MemoryExit = { kind: "smaller_size", size: { width: 1536, height: 1536 }, text: "" };
const tiles: MemoryExit = { kind: "tiled_decode", raw: { key: "tiled_decode", value: true }, text: "" };
const disk: MemoryExit = { kind: "weights_from_disk", setting: { key: "memory_mode", value: "disk" }, text: "" };

const larger: MemoryProblem = {
  code: "model_larger_than_card", blocks: true, memory: "card", when: "loading", needed_bytes: 13 * GIB, budget_bytes: 6 * GIB, text: "", exits: [toRam, quant],
};

const word = (words: Words) => `${words.key}${words.values ? ` ${JSON.stringify(words.values)}` : ""}`;

const model: ModelCard = {
  id: "m", name: "M", engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [], params: [],
  caps: { create: true, refine: true, mask: "native", edit_by_words: false, references: 0, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: true },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 2048 * 2048 },
};

const form = (plan: PlanLine): LaunchState => ({ mode: null, variation: "slight", model, prompt: "a lake", plan, sides: { left: 0, right: 0, top: 0, bottom: 0 }, hasStart: false, sections: [] });

function fixes(ran: MemoryExit[]): Fixes {
  return { openPanel: () => {}, openModels: () => {}, focusPrompt: () => {}, useSize: () => {}, pickStart: () => {}, exit: (exit) => ran.push(exit), word };
}

describe("a memory problem of the plan on the main button", () => {
  it("is one problem with every way out as a button", () => {
    const ran: MemoryExit[] = [];
    const plan: PlanLine = { state: "ok", fit: "with_offload", seconds: null, otherStart: false, width: 1024, height: 1024, problems: [larger] };
    const problems = launchProblems(form(plan), fixes(ran));
    expect(blocking(problems)).toHaveLength(1);
    const [problem] = problems;
    expect(problem.words).toEqual({ key: "create.memory.problem.larger", values: { needed: "13.0", budget: "6.0" } });
    expect(problem.fix?.words.key).toBe("create.memory.exit.ramTimed");
    expect(problem.more?.map((fix) => fix.words)).toEqual([{ key: "create.memory.exit.quant", values: { quant: "Q4_K_M", size: "3.9" } }]);
    problem.fix?.run();
    problem.more?.[0].run();
    expect(ran).toEqual([toRam, quant]);
  });

  it("names the time of the swapping in a person's units", () => {
    expect(exitTime(toRam)).toEqual({ key: "create.launch.minutes", values: { value: 2 } });
    expect(exitTime({ ...toRam, seconds: 40 })).toEqual({ key: "create.launch.seconds", values: { value: 40 } });
    expect(exitTime({ ...toRam, seconds: undefined })).toBeNull();
    expect(exitWords({ ...toRam, seconds: undefined }, null)).toEqual({ key: "create.memory.exit.ram" });
    expect(exitWords(toRam, "~2 min")).toEqual({ key: "create.memory.exit.ramTimed", values: { time: "~2 min" } });
  });

  it("words every kind of exit and every problem", () => {
    expect(exitWords(size, null)).toEqual({ key: "create.memory.exit.size", values: { width: 1536, height: 1536 } });
    expect(exitWords(tiles, null).key).toBe("create.memory.exit.tiles");
    expect(exitWords(disk, null).key).toBe("create.memory.exit.disk");
    const codes = ["model_larger_than_card", "memory_short", "work_memory", "out_of_memory"] as const;
    expect(codes.map((code) => problemWords({ ...larger, code }).key)).toEqual([
      "create.memory.problem.larger", "create.memory.problem.ram", "create.memory.problem.work", "create.memory.problem.ranOut",
    ]);
  });

  it("a problem without exits still stops the launch and offers nothing", () => {
    const bare = memoryProblem({ ...larger, code: "work_memory", exits: [] }, 0, word, () => {});
    expect([bare.blocks, bare.fix, bare.more]).toEqual([true, undefined, []]);
  });

  it("a plan that does not fit and names no problem keeps the plain refusal", () => {
    const plan: PlanLine = { state: "ok", fit: "does_not_fit", seconds: null, otherStart: false, width: 1024, height: 1024, problems: [] };
    expect(launchProblems(form(plan), fixes([])).map((problem) => problem.id)).toEqual(["does-not-fit"]);
    const fitting: PlanLine = { state: "ok", fit: "with_offload", seconds: 30, otherStart: false, width: 1024, height: 1024, problems: [] };
    expect(launchProblems(form(fitting), fixes([]))).toEqual([]);
  });
});

describe("a click on a way out", () => {
  function hands(log: string[], fail = false): ExitHands {
    return {
      setSetting: async (key, value) => { if (fail) throw new Error("refused"); log.push(`setting ${key}=${value}`); },
      useSize: (to) => log.push(`size ${to.width}x${to.height}`),
      setRaw: (key, value) => log.push(`raw ${key}=${String(value)}`),
      installQuant: async (family, name) => { log.push(`install ${family} ${name}`); },
      replan: () => log.push("replan"),
      failed: (problem) => log.push(`failed ${(problem as Error).message}`),
    };
  }

  it("changes exactly what the exit names and asks the plan again", async () => {
    const log: string[] = [];
    for (const exit of [toRam, disk, size, tiles, quant, installedQuant]) await applyExit(exit, hands(log));
    expect(log).toEqual([
      "setting memory_mode=ram", "replan", "setting memory_mode=disk", "replan", "size 1536x1536", "replan",
      "raw tiled_decode=true", "replan", "setting quant.klein=Q4_K_M", "install klein Q4_K_M", "replan",
      "setting quant.klein=Q4_K_M", "replan",
    ]);
  });

  it("names which memory ran short and when, for every pair", () => {
    const pairs = (["card", "ram"] as const).flatMap((memory) => (["loading", "drawing", "decoding"] as const).map((when) => whereWords({ ...larger, memory, when }).key));
    expect(pairs).toEqual([
      "create.memory.where.card.loading", "create.memory.where.card.drawing", "create.memory.where.card.decoding",
      "create.memory.where.ram.loading", "create.memory.where.ram.drawing", "create.memory.where.ram.decoding",
    ]);
  });

  it("gives the choice back when the smaller quantization cannot be downloaded", async () => {
    const log: string[] = [];
    const refusing: ExitHands = { ...hands(log), installQuant: async () => { throw new Error("offline"); } };
    await applyExit(quant, refusing);
    expect(log).toEqual(["setting quant.klein=Q4_K_M", "setting quant.klein=auto", "failed offline"]);
  });

  it("says when the setting was refused and does not ask the plan", async () => {
    const log: string[] = [];
    await applyExit(toRam, hands(log, true));
    expect(log).toEqual(["failed refused"]);
  });
});

describe("the memory settings", () => {
  it("offers the usual limits and idle times, and keeps a value an agent set", () => {
    expect(limitChoices(0)).toEqual([0, 4096, 6144, 8192, 10240, 12288, 16384, 24576]);
    expect(limitChoices(5000)).toEqual([0, 4096, 5000, 6144, 8192, 10240, 12288, 16384, 24576]);
    expect(idleChoices(600)).toEqual([0, 60, 300, 600, 1800, 3600]);
    expect(idleChoices(90)).toEqual([0, 60, 90, 300, 600, 1800, 3600]);
    expect(reserveSteps(512, 16384)).toEqual({ min: 512, max: 16384, step: 512 });
  });

  it("the header says what the model holds and when it leaves", () => {
    const loaded = { engine: "e", set: "s", family: "f", vram_bytes: 5.5 * GIB, idle_seconds: 30, pinned: false, unloads_in_seconds: 570 };
    expect(loadedLine(loaded)).toEqual({ gigabytes: "5.5", minutes: 10 });
    expect(loadedLine({ ...loaded, unloads_in_seconds: 20 })).toEqual({ gigabytes: "5.5", minutes: 1 });
    expect(loadedLine({ ...loaded, pinned: true })).toEqual({ gigabytes: "5.5", minutes: null });
    expect(loadedLine({ ...loaded, vram_bytes: null, unloads_in_seconds: null })).toEqual({ gigabytes: null, minutes: null });
  });
});
