import { create } from "zustand";
import type { ModelCard } from "../../lib/art";
import type { Settings } from "./form/settings";
import { budgetsFor, type Budget } from "./form/size";
import type { SwitchChange, SwitchLine } from "./sections";

/** The notice of one model switch: every value that changed or was switched off, and one way to take all of them back. */
type SwitchNotice = { id: number; lines: SwitchLine[]; undos: (() => void)[] };

type State = {
  notice: SwitchNotice | null;
  /** Shows the notice of a switch in place of the last one; a switch that changed nothing shows nothing. */
  show: (lines: SwitchLine[], undos: (() => void)[]) => void;
  /** A change made outside a switch (the models list was read again) joins the notice on screen or starts one. */
  join: (change: SwitchChange) => void;
  /** Runs every undo of the notice, in the order they were given, and closes it. */
  undo: () => void;
  dismiss: () => void;
};

let noticeId = 0;

export const useSwitchNotice = create<State>((set, get) => ({
  notice: null,
  show: (lines, undos) => set({ notice: lines.length === 0 ? null : { id: ++noticeId, lines, undos } }),
  join: (change) => {
    const now = get().notice;
    set({ notice: { id: ++noticeId, lines: [...(now?.lines ?? []), ...change.lines], undos: [...(now?.undos ?? []), change.undo] } });
  },
  undo: () => {
    const now = get().notice;
    set({ notice: null });
    for (const undo of now?.undos ?? []) undo();
  },
  dismiss: () => set({ notice: null }),
}));

/** The settings of the form that belong to the model it stands on. */
export const settingsOf = (form: Settings): Settings => ({ steps: form.steps, guidance: form.guidance, sampler: form.sampler, scheduler: form.scheduler, raw: form.raw });

const FIELDS = [
  { id: "steps", key: "create.steps" },
  { id: "guidance", key: "create.form.guidance" },
  { id: "sampler", key: "create.form.sampler" },
  { id: "scheduler", key: "create.form.scheduler" },
] as const;

type Label = NonNullable<SwitchLine["fields"]>[number];

const sameValue = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The budget the new model keeps: none, a preset it can hold, and the 2K its rule turns into its nearest size. */
export function budgetFor(model: ModelCard | undefined, budget: Budget): Budget {
  if (budget === null || budget === "2k") return budget;
  return model && !budgetsFor(model).includes(budget) ? null : budget;
}

/**
 * The lines of a switch: the settings that went back to the new model's defaults (and the size when the model could not
 * keep it), and the settings that came back from what the person set for the model earlier. A value that stayed says nothing.
 */
export function settingsLines(before: Settings, after: Settings, size: { before: Budget; after: Budget; lost?: { width: number; height: number } | null }, names: { from: string; to: string }): SwitchLine[] {
  const toDefault: Label[] = [];
  const restored: Label[] = [];
  for (const field of FIELDS) {
    if (before[field.id] === after[field.id]) continue;
    (after[field.id] === "" ? toDefault : restored).push({ key: field.key });
  }
  const keys = [...new Set([...Object.keys(before.raw), ...Object.keys(after.raw)])].sort();
  for (const key of keys) {
    if (sameValue(before.raw[key], after.raw[key])) continue;
    (key in after.raw ? restored : toDefault).push({ text: key });
  }
  const lines: SwitchLine[] = [];
  if (size.before !== size.after) lines.push({ key: "create.switch.size", values: { model: names.to } });
  if (size.lost) lines.push({ key: "create.switch.exactSize", values: { model: names.to, width: size.lost.width, height: size.lost.height } });
  if (toDefault.length > 0) lines.push({ key: "create.switch.defaults", values: { model: names.to, previous: names.from }, fields: toDefault });
  if (restored.length > 0) lines.push({ key: "create.switch.restored", values: { model: names.to }, fields: restored });
  return lines;
}
