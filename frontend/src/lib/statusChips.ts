import type { ParseKeys } from "i18next";
import type { SaveStatus } from "../components/projects/autosave";

/** What the status line is told; a part nothing reports yet is absent and gets no chip. */
export type StatusFacts = {
  /** Whether the service answers. */
  online: boolean;
  /** Where the pictures are counted, as the engine settings choose it (`auto`, `gpu`, `vulkan`, `cpu`); null until read. */
  device: string | null;
  /** The run mode of the settings (`local`, `cloud`, `mixed`); null until read. Only a mode other than local gets a chip. */
  runMode: string | null;
  /** The model held in memory and the card memory it takes. */
  loaded: { name: string; vramBytes: number | null } | null;
  queue: { waiting: number; paused: boolean } | null;
  /** Errors of the journal a person has not looked at. */
  unseenErrors: number;
  autosave?: "saving" | "saved" | "failed";
  /** Pictures in the gallery. */
  gallery?: number;
};

export function autosaveOf(project: { current: object | null; status: SaveStatus; conflict: object | null }): StatusFacts["autosave"] {
  if (!project.current) return undefined;
  if (project.conflict || project.status === "conflict" || project.status === "failed") return "failed";
  return project.status === "saved" ? "saved" : "saving";
}

export type ChipTone = "plain" | "work" | "warn" | "bad";
export type ChipId = "connection" | "device" | "runMode" | "model" | "queue" | "gallery" | "autosave" | "notices";
/** Where a click on the chip leads; absent: the chip only tells. */
export type ChipAction = "queue" | "journal" | "library" | "retry";
/** A chip says either the window's words (`key`) or a name the service gave (`name`); `gb` is the card memory to add
 * after it, in gigabytes. */
export type Chip = {
  id: ChipId; tone: ChipTone; action?: ChipAction;
  key?: ParseKeys<"t">; values?: Record<string, string | number>;
  name?: string; gb?: string;
};

const GIB = 1024 ** 3;
const DEVICE_NAMES: Record<string, string> = { gpu: "GPU (CUDA)", vulkan: "Vulkan", cpu: "CPU" };

/** A lost connection takes the whole line. An empty queue and a fully seen journal get no chips. */
export function chipsOf(facts: StatusFacts): Chip[] {
  if (!facts.online) return [{ id: "connection", tone: "bad", key: "frame.chip.offline", action: "retry" }];
  const chips: Chip[] = [];
  if (facts.device) chips.push(deviceChip(facts.device));
  if (facts.runMode && facts.runMode !== "local") chips.push(runModeChip(facts.runMode));
  if (facts.loaded) {
    const { name, vramBytes } = facts.loaded;
    chips.push(vramBytes === null ? { id: "model", tone: "plain", name } : { id: "model", tone: "plain", name, gb: (vramBytes / GIB).toFixed(1) });
  }
  if (facts.queue?.paused && facts.queue.waiting > 0) chips.push({ id: "queue", tone: "warn", key: "frame.chip.queuePaused", values: { count: facts.queue.waiting }, action: "queue" });
  else if (facts.queue && facts.queue.waiting > 0) chips.push({ id: "queue", tone: "work", key: "frame.chip.queue", values: { count: facts.queue.waiting }, action: "queue" });
  if (facts.gallery !== undefined) chips.push({ id: "gallery", tone: "plain", key: "frame.chip.gallery", values: { count: facts.gallery }, action: "library" });
  if (facts.autosave === "saving") chips.push({ id: "autosave", tone: "work", key: "frame.chip.saving" });
  else if (facts.autosave === "failed") chips.push({ id: "autosave", tone: "bad", key: "frame.chip.saveFailed" });
  else if (facts.autosave === "saved") chips.push({ id: "autosave", tone: "plain", key: "frame.chip.saved" });
  if (facts.unseenErrors > 0) chips.push({ id: "notices", tone: "warn", key: "frame.chip.notices", values: { count: facts.unseenErrors }, action: "journal" });
  return chips;
}

/** The device as the engine settings name it (`ModelsSection`): "auto" in the window's words, the rest by name. */
function deviceChip(device: string): Chip {
  if (device === "auto") return { id: "device", tone: "plain", key: "settings.auto" };
  return { id: "device", tone: "plain", name: Object.hasOwn(DEVICE_NAMES, device) ? DEVICE_NAMES[device] : device };
}

function runModeChip(mode: string): Chip {
  if (mode === "cloud") return { id: "runMode", tone: "plain", key: "frame.chip.cloud" };
  if (mode === "mixed") return { id: "runMode", tone: "plain", key: "frame.chip.mixed" };
  return { id: "runMode", tone: "plain", name: mode };
}
