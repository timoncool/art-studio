import { ApiError } from "../../lib/api";
import { ArtError, type ChosenQuant, type MemoryStatus } from "../../lib/art";

type Loaded = NonNullable<MemoryStatus["status"]["loaded"]>;

/** What the header says about the loaded model: its memory on the card in gigabytes and the whole minutes until it leaves. */
export function loadedLine(loaded: Loaded): { gigabytes: string | null; minutes: number | null } {
  return {
    gigabytes: loaded.vram_bytes == null || loaded.vram_bytes === 0 ? null : (loaded.vram_bytes / 1024 ** 3).toFixed(1),
    minutes: loaded.pinned || loaded.unloads_in_seconds == null ? null : Math.max(1, Math.ceil(loaded.unloads_in_seconds / 60)),
  };
}

/** A palette command that sets a chosen quantization back to the card's choice. */
export type QuantCommand = { id: string; model: string; quant: string; setting: { key: string; value: string } };

export function quantCommands(quants: ChosenQuant[]): QuantCommand[] {
  return quants.map((chosen) => ({
    id: `memory-quant-auto-${chosen.family}`,
    model: chosen.name,
    quant: chosen.quant,
    setting: { key: `quant.${chosen.family}`, value: "auto" },
  }));
}

/** What a refused request of the memory says: its words and its code, shown in brackets. */
export type Failure = { reason: string; code: string };

/** The words and the code of a refusal: a route's own code, else the network's. */
export function failureOf(problem: unknown): Failure {
  if (problem instanceof ArtError) return { reason: problem.message || problem.code, code: problem.code };
  if (problem instanceof ApiError) return { reason: problem.detail || problem.code, code: problem.code };
  if (problem instanceof TypeError) return { reason: problem.message, code: "network" };
  return { reason: problem instanceof Error ? problem.message : String(problem), code: "request_failed" };
}
