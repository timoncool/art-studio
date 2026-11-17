import { create } from "zustand";
import type { Card, Entry, SourceInfo } from "../../lib/catalog";
import { catalog } from "../../lib/catalogClient";
import { useCreate } from "../create/createStore";
import { clampTile, failureView, filtersFor, keptFilters, searchQuery, siteFamilies, tileMark, TILE_DEFAULT, toggleFamily, type FailureView, type Filters, type Hide, type TileMark } from "./modelsLogic";

export const MINE = "mine";

const ADULT_KEY = "art-studio:models-adult";
const TILE_KEY = "art-studio:models-tile";
const FILTERS_KEY = "art-studio:models-filters";
const HIDE_KEY = "art-studio:models-hide";
const TYPING_PAUSE = 400;

function saved(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function keep(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch (problem) { console.warn("[models] a setting of the screen was not kept:", problem); }
}

/** What was kept under `key` as JSON; null when nothing was, or it is not JSON. */
function savedJson(key: string): unknown {
  const text = saved(key);
  if (text === null) return null;
  try { return JSON.parse(text) as unknown; } catch { return null; }
}
function savedFilters(): Record<string, unknown> {
  const kept = savedJson(FILTERS_KEY);
  return kept && typeof kept === "object" ? (kept as Record<string, unknown>) : {};
}
function savedHide(): Hide {
  const kept = savedJson(HIDE_KEY);
  const on = (name: keyof Hide) => !!kept && typeof kept === "object" && (kept as Record<string, unknown>)[name] === true;
  return { installed: on("installed"), early: on("early"), paid: on("paid") };
}

export type Opened = { source: string; id: string };
type Phase = "idle" | "loading" | "ready" | "failed";

type State = {
  sources: SourceInfo[];
  sourcesPhase: Phase;
  sourcesProblem: FailureView | null;
  /** `MINE` or a source's id. */
  tab: string;
  /** The filters of each source's tab, made when the tab is first opened. */
  filters: Record<string, Filters>;
  mineText: string;
  adult: boolean;
  tile: number;
  items: Card[];
  next: string | null;
  phase: Phase;
  problem: FailureView | null;
  loadingMore: boolean;
  moreProblem: FailureView | null;
  opened: Opened | null;
  entry: Entry | null;
  entryPhase: Phase;
  entryProblem: FailureView | null;
  version: string | null;
  /** The frame of a tile whose page was read, by `source:id`: the page knows more than the tile's card. */
  marks: Record<string, TileMark | null>;
  /** The source whose key sheet is open. */
  keysOf: string | null;
  init: () => Promise<void>;
  loadSources: () => Promise<void>;
  setTab: (tab: string) => void;
  setText: (text: string) => void;
  setFilters: (patch: Partial<Omit<Filters, "text" | "families">>) => void;
  toggleFamily: (id: string) => void;
  anyBase: () => void;
  /** Leaves one family chosen: the one of the set the Create screen has. */
  onlyBase: (id: string) => void;
  hide: Hide;
  setHide: (patch: Partial<Hide>) => void;
  /** The name of the file of the open version whose download is being asked. */
  installing: string | null;
  setInstalling: (file: string | null) => void;
  setAdult: (adult: boolean) => void;
  setTile: (tile: number) => void;
  search: () => Promise<void>;
  more: () => Promise<void>;
  retryMore: () => Promise<void>;
  open: (opened: Opened) => Promise<void>;
  /** Reads the open page again, keeping the chosen version: after the "18+" switch, an install or a deletion. */
  reread: () => Promise<void>;
  close: () => void;
  /** Opens the tile before or after the open one. */
  step: (by: 1 | -1) => void;
  setVersion: (id: string) => void;
  setKeysOf: (source: string | null) => void;
};

export const useModels = create<State>((set, get) => {
  let searchAsk = 0;
  let entryAsk = 0;
  let typing: ReturnType<typeof setTimeout> | undefined;
  const sourceOf = (state: State) => state.sources.find((source) => source.id === state.tab);
  const patchFilters = (change: (filters: Filters, source: SourceInfo) => Filters) => {
    const state = get();
    const source = sourceOf(state);
    if (!source) return;
    const filters = { ...state.filters, [source.id]: change(state.filters[source.id], source) };
    set({ filters });
    keep(FILTERS_KEY, JSON.stringify(Object.fromEntries(Object.entries(filters).map(([id, one]) => [id, { ...one, text: "" }]))));
    void get().search();
  };
  return {
    sources: [], sourcesPhase: "idle", sourcesProblem: null, tab: MINE, filters: {}, mineText: "",
    adult: saved(ADULT_KEY) === "1", tile: clampTile(Number(saved(TILE_KEY) ?? TILE_DEFAULT)),
    items: [], next: null, phase: "idle", problem: null, loadingMore: false, moreProblem: null,
    opened: null, entry: null, entryPhase: "idle", entryProblem: null, version: null, marks: {}, keysOf: null,
    hide: savedHide(), installing: null,
    init: async () => {
      if (!useCreate.getState().loaded) await useCreate.getState().load();
      if (get().sourcesPhase === "idle") await get().loadSources();
    },
    loadSources: async () => {
      set((state) => ({ sourcesPhase: state.sources.length ? "ready" : "loading", sourcesProblem: null }));
      try {
        set({ sources: await catalog.sources(), sourcesPhase: "ready" });
      } catch (problem) {
        set({ sourcesPhase: "failed", sourcesProblem: failureView(problem) });
      }
    },
    setTab: (tab) => {
      const state = get();
      clearTimeout(typing);
      const source = state.sources.find((one) => one.id === tab);
      if (!source) return set({ tab: MINE });
      const families = siteFamilies(useCreate.getState().models).map((family) => family.id);
      const fresh = () => keptFilters(savedFilters()[tab], source, families) ?? filtersFor(source, families);
      set({ tab, filters: state.filters[tab] ? state.filters : { ...state.filters, [tab]: fresh() } });
      void get().search();
    },
    setText: (text) => {
      const state = get();
      const source = sourceOf(state);
      if (!source) return set({ mineText: text });
      set({ filters: { ...state.filters, [source.id]: { ...state.filters[source.id], text } } });
      clearTimeout(typing);
      typing = setTimeout(() => { void get().search(); }, TYPING_PAUSE);
    },
    setFilters: (patch) => patchFilters((filters) => ({ ...filters, ...patch })),
    toggleFamily: (id) => patchFilters((filters, source) => ({ ...filters, families: toggleFamily(source, filters.families, id) })),
    anyBase: () => patchFilters((filters) => ({ ...filters, families: [] })),
    onlyBase: (id) => patchFilters((filters) => ({ ...filters, families: [id] })),
    setHide: (patch) => {
      const hide = { ...get().hide, ...patch };
      keep(HIDE_KEY, JSON.stringify(hide));
      set({ hide });
    },
    setInstalling: (installing) => set({ installing }),
    setAdult: (adult) => {
      keep(ADULT_KEY, adult ? "1" : "0");
      set({ adult });
      if (sourceOf(get())?.adult_toggle) void get().search();
      void get().reread();
    },
    setTile: (value) => {
      const tile = clampTile(value);
      keep(TILE_KEY, String(tile));
      set({ tile });
    },
    search: async () => {
      const state = get();
      const source = sourceOf(state);
      if (!source) return;
      clearTimeout(typing);
      const mine = ++searchAsk;
      set({ phase: "loading", problem: null, items: [], next: null, loadingMore: false, moreProblem: null });
      try {
        const page = await catalog.search(searchQuery(source, state.filters[source.id], state.adult, null));
        if (mine === searchAsk) set({ phase: "ready", items: page.items, next: page.next });
      } catch (problem) {
        if (mine === searchAsk) set({ phase: "failed", problem: failureView(problem) });
      }
    },
    more: async () => {
      const state = get();
      const source = sourceOf(state);
      if (!source || !state.next || state.loadingMore || state.moreProblem || state.phase !== "ready") return;
      const mine = searchAsk;
      set({ loadingMore: true });
      try {
        const page = await catalog.search(searchQuery(source, state.filters[source.id], state.adult, state.next));
        if (mine !== searchAsk) return;
        set((now) => {
          const have = new Set(now.items.map((card) => card.id));
          return { loadingMore: false, items: [...now.items, ...page.items.filter((card) => !have.has(card.id))], next: page.next };
        });
      } catch (problem) {
        if (mine === searchAsk) set({ loadingMore: false, moreProblem: failureView(problem) });
      }
    },
    retryMore: async () => {
      set({ moreProblem: null });
      await get().more();
    },
    open: async (opened) => {
      const state = get();
      const mine = ++entryAsk;
      set({ opened, entry: null, entryPhase: "loading", entryProblem: null, version: null, installing: null });
      const adult = state.adult && !!state.sources.find((source) => source.id === opened.source)?.adult_toggle;
      try {
        const entry = await catalog.entry(opened.source, opened.id, adult);
        if (mine === entryAsk) set((now) => ({ entry, entryPhase: "ready", version: entry.versions[0]?.id ?? null, marks: { ...now.marks, [`${entry.source}:${entry.id}`]: tileMark(entry, entry.versions) } }));
      } catch (problem) {
        if (mine === entryAsk) set({ entryPhase: "failed", entryProblem: failureView(problem) });
      }
    },
    reread: async () => {
      const state = get();
      const { opened, version } = state;
      if (!opened || state.entryPhase === "loading") return;
      const mine = ++entryAsk;
      const adult = state.adult && !!state.sources.find((source) => source.id === opened.source)?.adult_toggle;
      try {
        const entry = await catalog.entry(opened.source, opened.id, adult);
        if (mine !== entryAsk) return;
        const kept = entry.versions.find((one) => one.id === version) ?? entry.versions[0];
        set((now) => ({
          entry, entryPhase: "ready", entryProblem: null, version: kept ? kept.id : null,
          marks: { ...now.marks, [`${entry.source}:${entry.id}`]: tileMark(entry, entry.versions) },
          items: now.items.map((card) => (card.source === entry.source && card.id === entry.id ? { ...card, installed: entry.installed } : card)),
        }));
      } catch (problem) {
        if (mine === entryAsk) set({ entry: null, entryPhase: "failed", entryProblem: failureView(problem) });
      }
    },
    close: () => {
      entryAsk++;
      set({ opened: null, entry: null, entryPhase: "idle", entryProblem: null, version: null, installing: null });
    },
    step: (by) => {
      const { opened, items } = get();
      if (!opened) return;
      const at = items.findIndex((card) => card.source === opened.source && card.id === opened.id);
      const to = at < 0 ? undefined : items[at + by];
      if (to) void get().open({ source: to.source, id: to.id });
    },
    setVersion: (version) => set({ version, installing: null }),
    setKeysOf: (keysOf) => set({ keysOf }),
  };
});
