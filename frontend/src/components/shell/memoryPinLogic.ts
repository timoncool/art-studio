import type { ChosenQuant, MemoryStatus } from "../../lib/art";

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
