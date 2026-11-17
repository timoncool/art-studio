import type { ParseKeys } from "i18next";

/** What the status line is told; a part nothing reports yet is absent and gets no chip. */
export type StatusFacts = {
  /** Whether the service answers. */
  online: boolean;
  /** Where the pictures are counted (the engine's device), as the service names it. */
  device: string | null;
  /** The model held in memory and the card memory it takes. */
  loaded: { name: string; vramBytes: number | null } | null;
  queue: { waiting: number; paused: boolean } | null;
  /** Errors of the journal a person has not looked at. */
  unseenErrors: number;
  autosave?: "saving" | "saved" | "failed";
  /** Pictures in the gallery. */
  gallery?: number;
};

export type ChipTone = "plain" | "work" | "warn" | "bad";
export type ChipId = "connection" | "device" | "model" | "queue" | "gallery" | "autosave" | "notices";
/** Where a click on the chip leads; absent: the chip only tells. */
export type ChipAction = "queue" | "journal" | "library";
/** A chip says either the window's words (`key`) or a name the service gave (`name`); `gb` is the card memory to add
 * after it, in gigabytes. */
export type Chip = {
  id: ChipId; tone: ChipTone; action?: ChipAction;
  key?: ParseKeys<"t">; values?: Record<string, string | number>;
  name?: string; gb?: string;
};

const GIB = 1024 ** 3;

/** The chips of the status line, left to right. Nothing is said about what is normal: a lost connection, a waiting
 * queue, a failed save and unseen errors get a chip, their quiet states do not. */
export function chipsOf(facts: StatusFacts): Chip[] {
  if (!facts.online) return [{ id: "connection", tone: "bad", key: "frame.chip.offline" }];
  const chips: Chip[] = [];
  if (facts.device) chips.push({ id: "device", tone: "plain", name: facts.device });
  if (facts.loaded) {
    const { name, vramBytes } = facts.loaded;
    chips.push(vramBytes === null ? { id: "model", tone: "plain", name } : { id: "model", tone: "plain", name, gb: (vramBytes / GIB).toFixed(1) });
  }
  if (facts.queue?.paused) chips.push({ id: "queue", tone: "warn", key: "frame.chip.queuePaused", values: { count: facts.queue.waiting }, action: "queue" });
  else if (facts.queue && facts.queue.waiting > 0) chips.push({ id: "queue", tone: "work", key: "frame.chip.queue", values: { count: facts.queue.waiting }, action: "queue" });
  if (facts.gallery !== undefined) chips.push({ id: "gallery", tone: "plain", key: "frame.chip.gallery", values: { count: facts.gallery }, action: "library" });
  if (facts.autosave === "saving") chips.push({ id: "autosave", tone: "work", key: "frame.chip.saving" });
  else if (facts.autosave === "failed") chips.push({ id: "autosave", tone: "bad", key: "frame.chip.saveFailed" });
  else if (facts.autosave === "saved") chips.push({ id: "autosave", tone: "plain", key: "frame.chip.saved" });
  if (facts.unseenErrors > 0) chips.push({ id: "notices", tone: "warn", key: "frame.chip.notices", values: { count: facts.unseenErrors }, action: "journal" });
  return chips;
}
