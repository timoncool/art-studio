import { create } from "zustand";
import { art, type Asset, type ModelCard, type Recipe } from "../../../../lib/art";
import { touchSections } from "../../sections";
import { clampWeight, DEFAULT_WEIGHT, entryOf, reconcile, refreshed, type Entry } from "./logic";

const RECENT_KEY = "art-studio:lora-recent";
const RECENT_KEPT = 12;

export type Notice = { id: number; kind: "off" | "back"; names: string[]; undo: string[] };
export type Picker = { quick: boolean } | null;
export type Phase = "idle" | "loading" | "ready" | "error";

type State = {
  entries: Entry[];
  /** The installed LoRAs of every family: what is grey in the picker needs them as much as what is not. */
  assets: Asset[];
  phase: Phase;
  error: string | null;
  notice: Notice | null;
  recent: string[];
  picker: Picker;
  /** The model the stack was last put in line with: the form reloads its models list often, and a switch the person undid must stay undone. */
  modelKey: string | null;
  load: () => Promise<void>;
  loadRecent: () => void;
  add: (asset: Asset) => void;
  toggle: (id: string) => void;
  setWeight: (id: string, weight: number) => void;
  remove: (id: string) => void;
  clear: () => void;
  switchOff: (ids: string[]) => void;
  applyModel: (model: ModelCard | undefined) => void;
  undo: () => void;
  dismiss: () => void;
  open: (quick: boolean) => void;
  close: () => void;
  recall: (recipe: Recipe) => void;
};

let noticeId = 0;
let reading = false;
let askedAgain = false;
const message = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));

const patch = (entries: Entry[], id: string, change: (entry: Entry) => Entry): Entry[] => entries.map((entry) => (entry.asset === id ? change(entry) : entry));

export const useLora = create<State>((set, get) => ({
  entries: [], assets: [], phase: "idle", error: null, notice: null, recent: [], picker: null, modelKey: null,
  load: async () => {
    if (reading) {
      askedAgain = true;
      return;
    }
    reading = true;
    try {
      do {
        askedAgain = false;
        if (get().phase !== "ready") set({ phase: "loading", error: null });
        try {
          const assets = await art.assets({ kind: "lora" });
          set((state) => ({
            assets, phase: "ready", error: null,
            entries: state.entries.map((entry) => {
              const found = assets.find((asset) => asset.id === entry.asset);
              return found ? refreshed(entry, found) : entry;
            }),
          }));
        } catch (problem) {
          set({ phase: "error", error: message(problem) });
        }
      } while (askedAgain);
    } finally {
      reading = false;
    }
  },
  loadRecent: () => {
    try {
      const kept: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
      if (Array.isArray(kept)) set({ recent: kept.filter((id): id is string => typeof id === "string").slice(0, RECENT_KEPT) });
    } catch (problem) {
      console.warn("[lora] the recent LoRAs were not read:", problem);
    }
  },
  add: (asset) => {
    const recent = [asset.id, ...get().recent.filter((id) => id !== asset.id)].slice(0, RECENT_KEPT);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch (problem) { console.warn("[lora] the recent LoRAs were not kept:", problem); }
    set((state) => ({ recent, entries: state.entries.some((entry) => entry.asset === asset.id) ? state.entries : [...state.entries, entryOf(asset)] }));
  },
  toggle: (id) => set((state) => ({ entries: patch(state.entries, id, (entry) => ({ ...entry, enabled: !entry.enabled, autoOff: false })) })),
  setWeight: (id, weight) => set((state) => ({ entries: patch(state.entries, id, (entry) => ({ ...entry, weight: clampWeight(weight) })) })),
  remove: (id) => set((state) => ({ entries: state.entries.filter((entry) => entry.asset !== id) })),
  clear: () => set({ entries: [] }),
  switchOff: (ids) => set((state) => ({ entries: state.entries.map((entry) => (ids.includes(entry.asset) ? { ...entry, enabled: false, autoOff: false } : entry)) })),
  applyModel: (model) => {
    if (!model) return;
    const key = `${model.id}|${model.family}|${model.caps.lora}`;
    if (key === get().modelKey) return;
    set({ modelKey: key });
    const { entries, off, back } = reconcile(get().entries, model);
    if (off.length === 0 && back.length === 0) return;
    const kind = off.length > 0 ? "off" : "back";
    const named = kind === "off" ? off : back;
    set({ entries, notice: { id: ++noticeId, kind, names: named.map((entry) => entry.name), undo: named.map((entry) => entry.asset) } });
  },
  undo: () => {
    const notice = get().notice;
    if (!notice) return;
    const enabled = notice.kind === "off";
    set((state) => ({ notice: null, entries: state.entries.map((entry) => (notice.undo.includes(entry.asset) ? { ...entry, enabled, autoOff: false } : entry)) }));
  },
  dismiss: () => set({ notice: null }),
  open: (quick) => set({ picker: { quick } }),
  close: () => set({ picker: null }),
  recall: (recipe) => {
    const known = get().assets;
    const asked = recipe.loras ? recipe.loras : [];
    set({
      notice: null,
      entries: asked.map((ref) => {
        const asset = known.find((one) => one.id === ref.asset);
        if (asset) return entryOf(asset, ref.weight);
        return { asset: ref.asset, name: ref.asset, family: null, base: null, triggers: [], weight: clampWeight(ref.weight === undefined ? DEFAULT_WEIGHT : ref.weight), enabled: true, autoOff: false };
      }),
    });
  },
}));

useLora.subscribe((state, before) => {
  if (state.entries !== before.entries || state.phase !== before.phase) touchSections();
});
