import { create } from "zustand";
import { matchesProfile, recalledSpeed, speedOf, type Speed } from "./speed";
import { art, type Asset, type ModelCard, type Recipe } from "../../../../lib/art";
import { useFamilies } from "../../../models/familiesStore";
import { useCreate } from "../../createStore";
import { touchSections, type SwitchChange, type SwitchLine, type Words } from "../../sections";
import { clampWeight, DEFAULT_WEIGHT, entryOf, fitOf, recommendedWeight, reconcile, refreshed, stops, type Entry } from "./logic";

const RECENT_KEY = "art-studio:lora-recent";
const RECENT_KEPT = 12;
const FAVORITE_KEY = "art-studio:lora-favorites";

/** What a removal took out, with the place each entry had; what a model switch changed is told by the form's one notice. */
export type Notice = { id: number; names: string[]; removed: { entry: Entry; index: number }[] };
export type Picker = { quick: boolean } | null;
export type Phase = "idle" | "loading" | "ready" | "error";

type State = {
  speed: Speed | null;
  entries: Entry[];
  /** The installed LoRAs of every family; saved rows still need their assets after a model switch. */
  assets: Asset[];
  phase: Phase;
  error: string | null;
  notice: Notice | null;
  recent: string[];
  favorites: string[];
  toggleFavorite: (id: string) => void;
  picker: Picker;
  /** The model the stack was last put in line with: the form reloads its models list often, and a switch the person undid must stay undone. */
  modelKey: string | null;
  load: () => Promise<void>;
  loadRecent: () => void;
  add: (asset: Asset) => Words | null;
  toggle: (id: string) => void;
  setWeight: (id: string, weight: number) => void;
  remove: (id: string) => void;
  clear: () => void;
  take: (which: (entry: Entry) => boolean) => void;
  /** Brings up the picker host, the keys and the model watch; a failed start is kept in `bootError` and tried again by the next call. */
  boot: () => void;
  bootError: string | null;
  switchOff: (ids: string[]) => void;
  /** Puts the stack in line with the model; what changed is returned for the form's notice, with the way to take it back. */
  applyModel: (model: ModelCard | undefined, force?: boolean) => SwitchChange | null;
  undo: () => void;
  dismiss: () => void;
  open: (quick: boolean) => void;
  close: () => void;
  recall: (recipe: Recipe, installed?: Asset[]) => void;
};

let noticeId = 0;
let reading = false;
let askedAgain = false;
let booted = false;
const message = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));

const patch = (entries: Entry[], id: string, change: (entry: Entry) => Entry): Entry[] => entries.map((entry) => (entry.asset === id ? change(entry) : entry));

export const useLora = create<State>((set, get) => ({
  speed: null,
  entries: [], assets: [], phase: "idle", error: null, notice: null, recent: [], favorites: [], picker: null, modelKey: null, bootError: null,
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
  toggleFavorite: (id) => {
    const before = get().favorites;
    const favorites = before.includes(id) ? before.filter((one) => one !== id) : [...before, id];
    try {
      localStorage.setItem(FAVORITE_KEY, JSON.stringify(favorites));
      set({ favorites });
    } catch (problem) {
      set({ bootError: message(problem) });
    }
  },
  loadRecent: () => {
    try {
      const ids: unknown = JSON.parse(localStorage.getItem(FAVORITE_KEY) ?? "[]");
      if (Array.isArray(ids)) set({ favorites: ids.filter((id): id is string => typeof id === "string") });
    } catch (problem) {
      console.warn("[lora] favorites were not read:", problem);
    }
    try {
      const kept: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
      if (Array.isArray(kept)) set({ recent: kept.filter((id): id is string => typeof id === "string").slice(0, RECENT_KEPT) });
    } catch (problem) {
      console.warn("[lora] the recent LoRAs were not read:", problem);
    }
  },
  add: (asset): Words | null => {
    if (speedOf(asset.id)) return { key: "lora.speed.managed" };
    const { models, modelId } = useCreate.getState();
    const model = models.find((card) => card.id === modelId);
    if (model && stops(fitOf(model, asset.family, asset.also_fits))) {
      return model.caps.lora
        ? { key: "lora.reason.wrongFamily", values: { base: asset.base || asset.family || "", model: model.name } }
        : { key: "lora.reason.unsupported", values: { model: model.name } };
    }
    const recent = [asset.id, ...get().recent.filter((id) => id !== asset.id)].slice(0, RECENT_KEPT);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch (problem) { console.warn("[lora] the recent LoRAs were not kept:", problem); }
    const family = useFamilies.getState().overview?.families.find((one) => one.id === asset.family);
    set((state) => ({ recent, entries: state.entries.some((entry) => entry.asset === asset.id) ? state.entries : [...state.entries, entryOf(asset, recommendedWeight(asset, family?.lora_weight, model?.family))] }));
    return null;
  },
  toggle: (id) => set((state) => ({ entries: patch(state.entries, id, (entry) => ({ ...entry, enabled: !entry.enabled, autoOff: false })) })),
  setWeight: (id, weight) => set((state) => ({ entries: patch(state.entries, id, (entry) => ({ ...entry, weight: clampWeight(weight) })) })),
  remove: (id) => get().take((entry) => entry.asset === id),
  clear: () => get().take(() => true),
  take: (which) => {
    const removed = get().entries.flatMap((entry, index) => (which(entry) ? [{ entry, index }] : []));
    if (removed.length === 0) return;
    set((state) => ({
      entries: state.entries.filter((entry) => !which(entry)),
      notice: { id: ++noticeId, names: removed.map((one) => one.entry.name), removed },
    }));
  },
  boot: () => {
    if (booted || typeof window === "undefined" || typeof document === "undefined") return;
    booted = true;
    // the form calls a section while it draws: the first state change waits until it has finished
    queueMicrotask(() => {
      if (get().bootError !== null) set({ bootError: null });
      import("./watch").then((watch) => watch.start()).catch((problem: unknown) => {
        booted = false;
        set({ bootError: message(problem) });
      });
    });
  },
  switchOff: (ids) => set((state) => ({ entries: state.entries.map((entry) => (ids.includes(entry.asset) ? { ...entry, enabled: false, autoOff: false } : entry)) })),
  applyModel: (model, force = false) => {
    if (!model) return null;
    const key = `${model.id}|${model.family}|${model.caps.lora}`;
    const keyBefore = get().modelKey;
    if (key === keyBefore && !force) return null;
    const previous = get().speed;
    const reset = previous && !matchesProfile(model, previous);
    set({ modelKey: key, speed: reset ? null : previous });
    const before = get().entries;
    const { entries, off, back } = reconcile(before, model);
    if (!reset && off.length === 0 && back.length === 0) return null;
    set({ entries });
    const lines: SwitchLine[] = [];
    if (reset) lines.push({ key: "lora.speed.reset" });
    if (off.length > 0) lines.push({ key: "lora.notice.off", values: { names: off.map((entry) => entry.name).join(", ") } });
    if (back.length > 0) lines.push({ key: "lora.notice.back", values: { names: back.map((entry) => entry.name).join(", ") } });
    const changed = new Set([...off, ...back].map((entry) => entry.asset));
    const was = new Map(before.filter((entry) => changed.has(entry.asset)).map((entry) => [entry.asset, { enabled: entry.enabled, autoOff: entry.autoOff }]));
    return {
      lines,
      undo: () => set((state) => ({
        modelKey: keyBefore,
        speed: reset ? previous : state.speed,
        entries: state.entries.map((entry) => {
          const own = was.get(entry.asset);
          return own ? { ...entry, ...own } : entry;
        }),
      })),
    };
  },
  undo: () => {
    const notice = get().notice;
    if (!notice) return;
    set((state) => {
      const entries = [...state.entries];
      for (const { entry, index } of notice.removed) {
        if (!entries.some((one) => one.asset === entry.asset)) entries.splice(Math.min(index, entries.length), 0, entry);
      }
      return { notice: null, entries };
    });
  },
  dismiss: () => set({ notice: null }),
  open: (quick) => {
    set({ picker: { quick } });
    if (useFamilies.getState().phase === "idle") void useFamilies.getState().load();
  },
  close: () => set({ picker: null }),
  recall: (recipe, installed) => {
    const cached = get().assets;
    const known = installed?.length ? [...cached.filter((asset) => !installed.some((one) => one.id === asset.id)), ...installed] : cached;
    const asked = recipe.loras ? recipe.loras : [];
    const speed = recalledSpeed(recipe);
    // Imported recipes store the effective sampler, not the unmodified base.
    if (speed && useCreate.getState().modelId === speed.model) {
      useCreate.getState().setForm({ steps: "", guidance: "", sampler: "", scheduler: "" });
    }
    set({
      speed,
      assets: known,
      notice: null,
      entries: asked.filter((ref) => ref.asset !== speed?.profile.asset).map((ref) => {
        const asset = known.find((one) => one.id === ref.asset);
        if (asset) return entryOf(asset, ref.weight);
        return { asset: ref.asset, name: ref.asset, family: null, base: null, triggers: [], weight: clampWeight(ref.weight === undefined ? DEFAULT_WEIGHT : ref.weight), enabled: true, autoOff: false };
      }),
    });
  },
}));

useLora.subscribe((state, before) => {
  if (state.entries !== before.entries || state.phase !== before.phase || state.bootError !== before.bootError ||
    state.speed !== before.speed || (state.speed && state.assets !== before.assets)) touchSections();
});
