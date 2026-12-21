import { create } from "zustand";
import { CatalogFailure, type Card, type Entry, type Media, type SourceInfo } from "../../lib/catalog";
import { catalog } from "../../lib/catalogClient";
import { useCreate } from "../create/createStore";
import { authorKey, clampTile, failureView, favouriteOf, filtersFor, hoverPictures, keptFavourites, keptFilters, keptHide, keptPresets, keptWords, lineageOf, offeredFamilies, presetOf, searchQuery, siteFamilies, TILE_DEFAULT, toggleFamily, withPreset, type FailureView, type Filters, type Hide, type Lineage, type Preset } from "./modelsLogic";

export const MINE = "mine";
export const RECOMMENDED = "recommended";

const ADULT_KEY = "art-studio:models-adult";
const ADULT_DEFAULT = false;
const TILE_KEY = "art-studio:models-tile";
const FILTERS_KEY = "art-studio:models-filters";
const HIDE_KEY = "art-studio:models-hide";
const PRESETS_KEY = "art-studio:models-presets";
const BASES_KEY = "art-studio:models-hidden-bases";
const BANNED_KEY = "art-studio:models-banned-authors";
const FAVOURITES_KEY = "art-studio:models-favourites";
const FAVOURITES_ONLY_KEY = "art-studio:models-favourites-only";
const IGNORED_KEY = "art-studio:models-ignored";
const TYPING_PAUSE = 400;

function saved(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch (problem) {
    console.warn(`[models] the setting kept under "${key}" was not read, the default is used:`, problem);
    return null;
  }
}
function keep(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch (problem) { console.warn("[models] a setting of the screen was not kept:", problem); }
}

/** What was kept under `key` as JSON; null when nothing was. A text that is not JSON is reported and counts as nothing kept. */
function savedJson(key: string): unknown {
  const text = saved(key);
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch (problem) {
    console.warn(`[models] what was kept under "${key}" is not JSON, the default is used:`, problem);
    return null;
  }
}
function savedFilters(): Record<string, unknown> {
  const kept = savedJson(FILTERS_KEY);
  return kept && typeof kept === "object" ? (kept as Record<string, unknown>) : {};
}

export type Opened = { source: string; id: string; preferredVersion?: string; red?: boolean; focusFiles?: string[] };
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
  /** The versions of a model whose page was read, by `source:id`: a tile's frame says "outdated" or "newer for another base" by them. */
  lineages: Record<string, Lineage>;
  /** The pictures a tile walks through under the pointer, by `source:id`, once the model was read. */
  pictures: Record<string, Media[]>;
  /** Why a model's pictures could not be read for its tile, by `source:id`. */
  pictureProblems: Record<string, FailureView>;
  /** Reads a model for the pictures of its tile: once for a model, one model at a time, and not while the site asks to wait. */
  hover: (card: Pick<Card, "source" | "id">) => Promise<void>;
  /** Filters kept under a name, by source. */
  presets: Record<string, Preset[]>;
  savePreset: (name: string) => void;
  applyPreset: (name: string) => void;
  dropPreset: (name: string) => void;
  /** The name of a preset that could not be applied: the site no longer has its order. */
  presetProblem: string | null;
  /** Families a person does not want among the base chips. */
  hiddenBases: string[];
  setBaseHidden: (id: string, hidden: boolean) => void;
  /** The authors whose models a person does not want in a site's grid, each as `source:author` in small letters. */
  banned: string[];
  setBanned: (source: string, author: string, banned: boolean) => void;
  /** The models a person marked, each with its card as it was then. */
  favourites: Card[];
  setFavourite: (card: Card, favourite: boolean) => void;
  /** A site's tab shows the favourites of that site instead of a search. */
  favouritesOnly: boolean;
  setFavouritesOnly: (only: boolean) => void;
  /** The models (`source:id`) and versions (`source:id:version`) a person asked not to be offered as updates. */
  ignored: string[];
  setIgnored: (key: string, ignored: boolean) => void;
  /** Why the open page could not be read again; the page as it was read before stays shown. */
  rereadProblem: FailureView | null;
  /** The source whose key sheet is open. */
  keysOf: string | null;
  init: () => Promise<void>;
  loadSources: () => Promise<void>;
  setTab: (tab: string) => void;
  browseLoras: (family: string, stillCurrent?: () => boolean) => Promise<boolean>;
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
  let activeHover: { source: string } | null = null;
  let hoverWait: { source: string; until: number } | null = null;
  let typing: ReturnType<typeof setTimeout> | undefined;
  const sourceOf = (state: State) => state.sources.find((source) => source.id === state.tab);
  const keyOf = (card: Pick<Card, "source" | "id">) => `${card.source}:${card.id}`;
  const adultFor = (state: State, source: string, red = false) =>
    (source === "civitai" && red) || (state.adult && !!state.sources.find((one) => one.id === source)?.adult_toggle);
  const offered = (state: State) => offeredFamilies(siteFamilies(useCreate.getState().models), state.hiddenBases).map((family) => family.id);
  const keepFilters = (filters: Record<string, Filters>) =>
    keep(FILTERS_KEY, JSON.stringify(Object.fromEntries(Object.entries(filters).map(([id, one]) => [id, { ...one, text: "" }]))));
  const search = async (fallback?: SourceInfo): Promise<void> => {
    const state = get();
    const source = sourceOf(state);
    // The favourites are shown from the kept list: the site is asked again when that switch goes off.
    if (!source || state.favouritesOnly) return;
    clearTimeout(typing);
    const mine = ++searchAsk;
    set({ phase: "loading", problem: null, items: [], next: null, loadingMore: false, moreProblem: null });
    try {
      const page = await catalog.search(searchQuery(source, state.filters[source.id], state.adult, null));
      if (mine === searchAsk) set({ phase: "ready", items: page.items, next: page.next });
    } catch (problem) {
      if (mine !== searchAsk) return;
      // A site may support base filters without knowing this particular family.
      const current = get();
      const selected = state.filters[source.id];
      if (fallback && problem instanceof CatalogFailure && problem.code === "unsupported_filter" &&
          current.tab === source.id && current.filters[source.id] === selected && !current.favouritesOnly) {
        const filters: Filters = { ...filtersFor(fallback, selected.families), kind: "lora", families: selected.families };
        set({ tab: fallback.id, filters: { ...current.filters, [fallback.id]: filters } });
        await search();
        return;
      }
      set({ phase: "failed", problem: failureView(problem) });
    }
  };
  const patchFilters = (change: (filters: Filters, source: SourceInfo) => Filters) => {
    const state = get();
    const source = sourceOf(state);
    if (!source) return;
    const filters = { ...state.filters, [source.id]: change(state.filters[source.id], source) };
    set({ filters });
    keepFilters(filters);
    void get().search();
  };
  /** What a read page tells the tiles: the versions and the pictures of the model. */
  const learned = (now: State, entry: Entry) => {
    const key = keyOf(entry);
    return {
      lineages: { ...now.lineages, [key]: lineageOf(entry.versions) },
      pictures: { ...now.pictures, [key]: hoverPictures(entry.versions) },
      pictureProblems: Object.fromEntries(Object.entries(now.pictureProblems).filter(([had]) => had !== key)),
    };
  };
  const keepPresets = (presets: Record<string, Preset[]>) => {
    keep(PRESETS_KEY, JSON.stringify(presets));
    set({ presets, presetProblem: null });
  };
  const adultChoice = saved(ADULT_KEY);
  if (adultChoice !== null && adultChoice !== "0" && adultChoice !== "1") {
    console.warn(`[models] the setting kept under "${ADULT_KEY}" is invalid, 18+ is disabled`);
  }
  return {
    sources: [], sourcesPhase: "idle", sourcesProblem: null, tab: RECOMMENDED, filters: {}, mineText: "",
    adult: adultChoice === null ? ADULT_DEFAULT : adultChoice === "1",
    tile: clampTile(Number(saved(TILE_KEY) ?? TILE_DEFAULT)),
    items: [], next: null, phase: "idle", problem: null, loadingMore: false, moreProblem: null,
    opened: null, entry: null, entryPhase: "idle", entryProblem: null, version: null, keysOf: null,
    lineages: {}, pictures: {}, pictureProblems: {}, presets: keptPresets(savedJson(PRESETS_KEY)), presetProblem: null, hiddenBases: keptWords(savedJson(BASES_KEY)),
    hide: keptHide(savedJson(HIDE_KEY)), installing: null, rereadProblem: null,
    banned: keptWords(savedJson(BANNED_KEY)), favourites: keptFavourites(savedJson(FAVOURITES_KEY)), favouritesOnly: saved(FAVOURITES_ONLY_KEY) === "1", ignored: keptWords(savedJson(IGNORED_KEY)),
    setBanned: (source, author, banned) => {
      const key = authorKey(source, author);
      const list = banned ? [...get().banned.filter((one) => one !== key), key] : get().banned.filter((one) => one !== key);
      keep(BANNED_KEY, JSON.stringify(list));
      set({ banned: list });
    },
    setFavourite: (card, favourite) => {
      const others = get().favourites.filter((one) => one.source !== card.source || one.id !== card.id);
      const favourites = favourite ? [...others, favouriteOf(card)] : others;
      keep(FAVOURITES_KEY, JSON.stringify(favourites));
      set({ favourites });
    },
    setFavouritesOnly: (favouritesOnly) => {
      keep(FAVOURITES_ONLY_KEY, favouritesOnly ? "1" : "0");
      set({ favouritesOnly });
      if (!favouritesOnly) void get().search();
    },
    setIgnored: (key, ignored) => {
      const list = ignored ? [...get().ignored.filter((one) => one !== key), key] : get().ignored.filter((one) => one !== key);
      keep(IGNORED_KEY, JSON.stringify(list));
      set({ ignored: list });
    },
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
    browseLoras: async (family, stillCurrent) => {
      if (!get().sources.length) await get().loadSources();
      // Loading the catalog may outlive the model or the picker that requested it.
      if (stillCurrent && !stillCurrent()) return false;
      const sources = get().sources.filter(source => source.family_filter !== false &&
        (!source.kind_filter || source.kind_filter.includes("lora")));
      const source = sources.find(one => one.id === "civitai") ?? sources[0];
      if (!source || !family) return false;
      clearTimeout(typing);
      get().close();
      const filters: Filters = { ...filtersFor(source, [family]), kind: "lora", families: [family] };
      set(state => ({ tab: source.id, favouritesOnly: false, presetProblem: null,
        filters: { ...state.filters, [source.id]: filters } }));
      void search(source.id === "civitai" ? sources.find(one => one.id === "hf") : undefined);
      return true;
    },
    setTab: (tab) => {
      const state = get();
      clearTimeout(typing);
      if (tab === RECOMMENDED) return set({ tab: RECOMMENDED });
      const source = state.sources.find((one) => one.id === tab);
      if (!source) return set({ tab: MINE });
      const families = offered(state);
      const fresh = () => keptFilters(savedFilters()[tab], source, families) ?? filtersFor(source, families);
      set({ tab, presetProblem: null, filters: state.filters[tab] ? state.filters : { ...state.filters, [tab]: fresh() } });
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
    savePreset: (name) => {
      const state = get();
      const source = sourceOf(state);
      if (!source || !name.trim()) return;
      const preset = presetOf(name, state.filters[source.id], state.hide);
      const had = state.presets[source.id];
      keepPresets({ ...state.presets, [source.id]: had ? withPreset(had, preset) : [preset] });
    },
    applyPreset: (name) => {
      const state = get();
      const source = sourceOf(state);
      const preset = source ? state.presets[source.id]?.find((one) => one.name === name) : undefined;
      if (!source || !preset) return;
      const filters = keptFilters(preset, source, offered(state));
      if (!filters) return set({ presetProblem: name });
      set({ presetProblem: null });
      get().setHide(preset.hide);
      patchFilters((now) => ({ ...filters, text: now.text }));
    },
    dropPreset: (name) => {
      const state = get();
      const source = sourceOf(state);
      const had = source ? state.presets[source.id] : undefined;
      if (!source || !had) return;
      keepPresets({ ...state.presets, [source.id]: had.filter((one) => one.name !== name) });
    },
    setBaseHidden: (id, hidden) => {
      const state = get();
      const hiddenBases = hidden ? [...state.hiddenBases.filter((one) => one !== id), id] : state.hiddenBases.filter((one) => one !== id);
      const filters = Object.fromEntries(Object.entries(state.filters).map(([source, one]) => [source, { ...one, families: one.families.filter((family) => !hiddenBases.includes(family)) }]));
      const source = sourceOf(state);
      const changed = !!source && filters[source.id].families.length !== state.filters[source.id].families.length;
      keep(BASES_KEY, JSON.stringify(hiddenBases));
      keepFilters(filters);
      set({ hiddenBases, filters });
      if (changed) void get().search();
    },
    setInstalling: (installing) => set({ installing }),
    setAdult: (adult) => {
      if (adult !== get().adult) {
        const switches = (id: string) => get().sources.some((source) => source.id === id && source.adult_toggle);
        if (activeHover && switches(activeHover.source)) activeHover = null;
        if (hoverWait && switches(hoverWait.source)) hoverWait = null;
      }
      keep(ADULT_KEY, adult ? "1" : "0");
      set({ adult, pictures: {}, pictureProblems: {} });
      if (sourceOf(get())?.adult_toggle) void get().search();
      void get().reread();
    },
    setTile: (value) => {
      const tile = clampTile(value);
      keep(TILE_KEY, String(tile));
      set({ tile });
    },
    search: () => search(),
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
      set({ opened, entry: null, entryPhase: "loading", entryProblem: null, rereadProblem: null, version: null, installing: null });
      try {
        const entry = await catalog.entry(opened.source, opened.id, adultFor(state, opened.source, opened.red));
        if (mine === entryAsk) {
          const version = entry.versions.find(v => v.id === opened.preferredVersion) ?? entry.versions[0];
          set((now) => ({ entry, entryPhase: "ready", version: version?.id ?? null, ...learned(now, entry) }));
        }
      } catch (problem) {
        if (mine === entryAsk) set({ entryPhase: "failed", entryProblem: failureView(problem) });
      }
    },
    reread: async () => {
      const state = get();
      const { opened } = state;
      if (!opened) return;
      // A page that is still being read was asked for with the settings of before: it is asked for again.
      if (state.entryPhase === "loading") return get().open(opened);
      const mine = ++entryAsk;
      try {
        const entry = await catalog.entry(opened.source, opened.id, adultFor(state, opened.source, opened.red));
        if (mine !== entryAsk) return;
        set((now) => {
          const kept = entry.versions.find((one) => one.id === now.version) ?? entry.versions[0];
          return { entry, entryPhase: "ready", entryProblem: null, rereadProblem: null, version: kept ? kept.id : null, ...learned(now, entry) };
        });
      } catch (problem) {
        if (mine !== entryAsk) return;
        const view = failureView(problem);
        // A page that was read stays as it is, with the reason it could not be read again; only a page that had nothing to show fails.
        set((now) => (now.entry ? { rereadProblem: view } : { entryPhase: "failed", entryProblem: view }));
      }
    },
    hover: async (card) => {
      const key = keyOf(card);
      const state = get();
      const waiting = hoverWait !== null && Date.now() < hoverWait.until;
      const cachedProblem = state.pictureProblems[key];
      if (activeHover || waiting || state.pictures[key] || (cachedProblem && cachedProblem.seconds === null)) return;
      const request = { source: card.source };
      activeHover = request;
      try {
        const entry = await catalog.entry(card.source, card.id, adultFor(state, card.source));
        if (activeHover !== request) return;
        set((now) => learned(now, entry));
      } catch (problem) {
        if (activeHover !== request) return;
        const view = failureView(problem);
        if (view.seconds !== null) hoverWait = { source: request.source, until: Date.now() + view.seconds * 1000 };
        set((now) => ({ pictureProblems: { ...now.pictureProblems, [key]: view } }));
      } finally {
        if (activeHover === request) activeHover = null;
      }
    },
    close: () => {
      entryAsk++;
      set({ opened: null, entry: null, entryPhase: "idle", entryProblem: null, rereadProblem: null, version: null, installing: null });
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
