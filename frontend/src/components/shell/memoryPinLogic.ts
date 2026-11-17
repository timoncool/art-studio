import type { MemoryStatus } from "../../lib/art";

type Loaded = NonNullable<MemoryStatus["status"]["loaded"]>;

/** What the header says about the loaded model: its memory on the card in gigabytes and the whole minutes until it leaves. */
export function loadedLine(loaded: Loaded): { gigabytes: string | null; minutes: number | null } {
  return {
    gigabytes: loaded.vram_bytes == null || loaded.vram_bytes === 0 ? null : (loaded.vram_bytes / 1024 ** 3).toFixed(1),
    minutes: loaded.pinned || loaded.unloads_in_seconds == null ? null : Math.max(1, Math.ceil(loaded.unloads_in_seconds / 60)),
  };
}
