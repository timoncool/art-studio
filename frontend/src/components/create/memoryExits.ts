import type { ParseKeys } from "i18next";
import type { MemoryExit, MemoryProblem } from "../../lib/art";
import type { Fix, Problem, Words } from "./sections";

const GIB = 1024 ** 3;
const gigabytes = (bytes: number) => (bytes / GIB).toFixed(1);

const PROBLEM_KEYS = {
  model_larger_than_card: "create.memory.problem.larger", memory_short: "create.memory.problem.ram",
  work_memory: "create.memory.problem.work", out_of_memory: "create.memory.problem.ranOut",
} as const satisfies Record<MemoryProblem["code"], ParseKeys>;

/** A planned time in a person's units: seconds below a minute and a half, whole minutes above. */
function time(seconds: number): Words {
  const whole = Math.max(1, Math.round(seconds));
  return whole < 90 ? { key: "create.launch.seconds", values: { value: whole } } : { key: "create.launch.minutes", values: { value: Math.round(whole / 60) } };
}

/** The words of a way out; `timeText` is the measured time of a picture after it, already worded. */
export function exitWords(exit: MemoryExit, timeText: string | null): Words {
  switch (exit.kind) {
    case "weights_to_ram": return timeText ? { key: "create.memory.exit.ramTimed", values: { time: timeText } } : { key: "create.memory.exit.ram" };
    case "weights_from_disk": return { key: "create.memory.exit.disk" };
    case "smaller_size": return { key: "create.memory.exit.size", values: { width: exit.size.width, height: exit.size.height } };
    case "smaller_quant": return { key: "create.memory.exit.quant", values: { quant: exit.quant.quant, size: gigabytes(exit.quant.bytes) } };
    case "tiled_decode": return { key: "create.memory.exit.tiles" };
  }
}

/** The time a way out names, as words for `t`; null when no run has measured it. */
export const exitTime = (exit: MemoryExit): Words | null => (exit.seconds == null ? null : time(exit.seconds));

export function problemWords(problem: MemoryProblem): Words {
  return { key: PROBLEM_KEYS[problem.code], values: { needed: gigabytes(problem.needed_bytes), budget: gigabytes(problem.budget_bytes) } };
}

/** Which memory ran short and at which stage of the picture, for a picture that failed. */
export function whereWords(problem: MemoryProblem): Words {
  return { key: `create.memory.where.${problem.memory}.${problem.when}` as const };
}

/**
 * A memory problem of the plan as a problem of the launch: its words and every way out as a button.
 * `word` turns words into text (the time inside a button's words is worded first); `run` applies an exit.
 */
export function memoryProblem(problem: MemoryProblem, at: number, word: (words: Words) => string, run: (exit: MemoryExit) => void): Problem {
  const fixes: Fix[] = problem.exits.map((exit) => {
    const timed = exitTime(exit);
    return { words: exitWords(exit, timed ? word(timed) : null), run: () => run(exit) };
  });
  return { id: `memory-${problem.code}-${at}`, words: problemWords(problem), blocks: problem.blocks, fix: fixes[0], more: fixes.slice(1) };
}

/** What a click on a way out does, by the hands the form gives it. */
export type ExitHands = {
  setSetting: (key: string, value: string) => Promise<unknown>;
  useSize: (size: { width: number; height: number }) => void;
  setRaw: (key: string, value: unknown) => void;
  installQuant: (family: string, quant: string) => Promise<unknown>;
  /** Asks the plan again once the exit changed what it was made from. */
  replan: () => void;
  failed: (problem: unknown) => void;
};

/** Applies a way out. Nothing is launched here: the plan is asked again and the button says what is left. */
export async function applyExit(exit: MemoryExit, hands: ExitHands): Promise<void> {
  try {
    switch (exit.kind) {
      case "weights_to_ram":
      case "weights_from_disk":
        await hands.setSetting(exit.setting.key, exit.setting.value);
        break;
      case "smaller_size":
        hands.useSize(exit.size);
        break;
      case "tiled_decode":
        hands.setRaw(exit.raw.key, exit.raw.value);
        break;
      case "smaller_quant":
        await hands.setSetting(exit.setting.key, exit.setting.value);
        if (!exit.quant.installed) {
          try {
            await hands.installQuant(exit.quant.family, exit.quant.quant);
          } catch (problem) {
            // a choice whose download never started would hide this way out from every later plan
            await hands.setSetting(exit.setting.key, "auto");
            throw problem;
          }
        }
        break;
    }
    hands.replan();
  } catch (problem) {
    hands.failed(problem);
  }
}
