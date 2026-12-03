import { create } from "zustand";
import { offerUndo } from "./undo";
import { keyLabel } from "./keyStore";

/** Which panels of the workplace are open, by panel id. */
export type Panels = Record<string, boolean>;
export type PanelGeometry = { placement?: "dock" | "floating"; dockWidth?: number; x?: number; y?: number };
export type Geometry = Record<string, PanelGeometry>;
type Snapshot = { panels: Panels; geometry?: Geometry };
/** A layout a person saved under a name. */
export type Layout = { id: string; name: string } & Snapshot;
/** What the window keeps: the person's layouts and the layout in force. */
export type Kept = { custom: Layout[]; active: string };

/** The layout the studio comes with: the picture in the centre, the panels closed, as Create opens on a first start.
 * It does not name the task strip, which Create keeps by itself. */
export const BUILT_IN_ID = "create";
export const BUILT_IN_PANELS: Panels = Object.freeze({ "create.settings": false, help: false });
/** Layouts reachable by Alt+1…4, the studio's own first. */
export const SLOTS = 4;
export const NAME_MAX = 40;

const KEY = "art-studio:layouts";
/** "Start over" puts saved layouts that could not be read under this key and the moment, so they are never lost. */
export const UNREADABLE_KEY = "art-studio:layouts.unreadable";
const EMPTY: Kept = { custom: [], active: BUILT_IN_ID };

/** A panel of the window a layout opens and closes. The panel stays mounted when closed, so its content is kept. */
export type PanelPort = {
  id: string;
  read: () => boolean;
  write: (open: boolean) => void;
  subscribe: (changed: () => void) => () => void;
  /** Implement both hooks and notify through subscribe. Read saved values, not viewport-clamped display values. */
  readGeometry?: () => PanelGeometry;
  /** Replaces raw geometry, including clearing fields absent from the replacement. */
  writeGeometry?: (geometry: PanelGeometry) => void;
};

const geometryFields = ["placement", "dockWidth", "x", "y"] as const;
const geometryDiffers = (saved: PanelGeometry, now: PanelGeometry): boolean =>
  geometryFields.some((field) => saved[field] !== undefined && saved[field] !== now[field]);

/** Whether the panels now differ from a layout. A panel the layout does not name is not compared. */
export function differs(saved: Panels, now: Panels, savedGeometry?: Geometry, nowGeometry?: Geometry): boolean {
  if (Object.keys(saved).some((id) => id in now && saved[id] !== now[id])) return true;
  return savedGeometry !== undefined && nowGeometry !== undefined &&
    Object.entries(savedGeometry).some(([id, geometry]) => Object.hasOwn(nowGeometry, id) && geometryDiffers(geometry, nowGeometry[id]));
}

export const snapshotOf = (kept: Kept, id: string): Snapshot | null =>
  id === BUILT_IN_ID ? { panels: BUILT_IN_PANELS } : kept.custom.find((layout) => layout.id === id) ?? null;

export const panelsOf = (kept: Kept, id: string): Panels | null =>
  snapshotOf(kept, id)?.panels ?? null;

/** The layout of a slot, counted from 1: the studio's own, then the person's in the order they were saved. */
export function slotId(kept: Kept, slot: number): string | null {
  if (slot === 1) return BUILT_IN_ID;
  return kept.custom[slot - 2]?.id ?? null;
}

/** Every layout in slot order, the studio's own first under the name the window gives it. */
export function layoutList(kept: Kept, ownName: string): { id: string; name: string }[] {
  return [{ id: BUILT_IN_ID, name: ownName }, ...kept.custom.map((layout) => ({ id: layout.id, name: layout.name }))];
}

export function cleanName(name: string): string {
  return name.trim().replace(/\s+/g, " ").slice(0, NAME_MAX);
}

/** Why a name cannot be given to a new layout; null when it can. */
export function nameProblem(kept: Kept, name: string): "empty" | "taken" | null {
  const clean = cleanName(name);
  if (!clean) return "empty";
  return kept.custom.some((layout) => layout.name.toLowerCase() === clean.toLowerCase()) ? "taken" : null;
}

export function withAdded(kept: Kept, layout: Layout): Kept {
  return { custom: [...kept.custom, layout], active: layout.id };
}

export function withPanels(kept: Kept, id: string, panels: Panels): Kept {
  return { ...kept, custom: kept.custom.map((layout) => (layout.id === id ? { ...layout, panels } : layout)) };
}

function withSaved(kept: Kept, saved: Layout): Kept {
  return { ...kept, custom: kept.custom.map((layout) => (layout.id === saved.id ? saved : layout)) };
}

/** Without a layout; the studio's own takes over when the removed one was in force. */
export function without(kept: Kept, id: string): Kept {
  return { custom: kept.custom.filter((layout) => layout.id !== id), active: kept.active === id ? BUILT_IN_ID : kept.active };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isPanels = (value: unknown): value is Panels =>
  isRecord(value) && Object.values(value).every((open) => typeof open === "boolean");

const isPanelGeometry = (value: unknown): value is PanelGeometry =>
  isRecord(value) && Object.entries(value).every(([field, entry]) => {
    if (field === "placement") return entry === undefined || entry === "dock" || entry === "floating";
    return (field === "dockWidth" || field === "x" || field === "y") && (entry === undefined || Number.isFinite(entry));
  });

/** Reads what the window kept. Text that is not a list of layouts is an error, never a quiet empty list. */
export function parseKept(text: string): Kept {
  const value = JSON.parse(text) as { custom?: unknown; active?: unknown };
  if (typeof value !== "object" || value === null || !Array.isArray(value.custom) || typeof value.active !== "string") throw new Error("not a list of layouts");
  const custom = value.custom.map((one: unknown): Layout => {
    const layout = one as Partial<Layout> | null;
    if (!layout || typeof layout.id !== "string" || typeof layout.name !== "string" || !isPanels(layout.panels)) throw new Error("a layout without an id, a name or panels");
    const { id, name, panels, geometry } = layout;
    if (geometry === undefined) return { id, name, panels };
    if (!isRecord(geometry) || !Object.values(geometry).every(isPanelGeometry)) throw new Error("a layout with invalid panel geometry");
    return { id, name, panels, geometry };
  });
  const active = value.active === BUILT_IN_ID || custom.some((layout) => layout.id === value.active) ? value.active : BUILT_IN_ID;
  return { custom, active };
}

function load(): { kept: Kept; unreadable: string | null } {
  let text: string | null;
  try {
    text = localStorage.getItem(KEY);
  } catch (problem) {
    console.error("[ERROR] the saved layouts could not be read from the browser storage:", problem);
    return { kept: EMPTY, unreadable: null };
  }
  if (text === null) return { kept: EMPTY, unreadable: null };
  try {
    return { kept: parseKept(text), unreadable: null };
  } catch (problem) {
    console.error("[ERROR] the saved layouts could not be read; nothing is written over them until the person starts over:", problem);
    return { kept: EMPTY, unreadable: text };
  }
}

function keep(kept: Kept): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
    return true;
  } catch (problem) {
    console.error("[ERROR] the layouts could not be kept:", problem);
    return false;
  }
}

type State = {
  kept: Kept;
  /** The panels as they are now. */
  now: Panels;
  nowGeometry?: Geometry;
  /** Opens and closes the panels as a layout says, and offers "Undo" when that changed anything. */
  apply: (id: string) => void;
  /** On a start: opens the panels as the person's layout in force was saved, since the panels do not keep themselves.
   * The studio's own layout is how the window starts, so it changes nothing. */
  restore: () => void;
  /** Saves the panels as they are under a new name; the name must pass `nameProblem`. */
  saveAs: (name: string) => void;
  /** Writes the panels as they are into the person's layout in force. */
  save: () => void;
  /** Puts the panels back as the layout in force was saved. */
  revert: () => void;
  remove: (id: string) => void;
  /** The text of saved layouts that could not be read: while it is here, nothing is written over it and the layouts
   * changed now last until the window closes. */
  unreadable: string | null;
  /** The browser storage refused the last write: the layouts last until the window closes. */
  notKept: boolean;
  /** Puts the unreadable text aside under `UNREADABLE_KEY` and keeps the layouts as they are now from then on. */
  startOver: () => void;
  /** Writes the layouts again after the browser storage refused; does nothing while unreadable ones wait. */
  keepAgain: () => void;
};

const ports = new Map<string, PanelPort>();
let writing = false;

function readAll(): Snapshot {
  const panels: [string, boolean][] = [];
  const geometry: [string, PanelGeometry][] = [];
  for (const port of ports.values()) {
    panels.push([port.id, port.read()]);
    if (!port.readGeometry || !port.writeGeometry) continue;
    const raw = port.readGeometry();
    if (!isPanelGeometry(raw)) throw new Error(`invalid geometry from panel ${port.id}`);
    geometry.push([port.id, { ...raw }]);
  }
  return geometry.length > 0
    ? { panels: Object.fromEntries(panels), geometry: Object.fromEntries(geometry) }
    : { panels: Object.fromEntries(panels) };
}

function current() {
  const { panels, geometry } = readAll();
  return { now: panels, nowGeometry: geometry };
}

function writeAll({ panels, geometry }: Snapshot, replaceGeometry = false) {
  writing = true;
  try {
    for (const port of ports.values()) {
      const { id } = port;
      if (geometry && Object.hasOwn(geometry, id) && port.readGeometry && port.writeGeometry) {
        const before = port.readGeometry();
        const saved = geometry[id];
        if (replaceGeometry) {
          if (geometryDiffers(saved, before) || geometryDiffers(before, saved)) port.writeGeometry({ ...saved });
        } else if (geometryDiffers(saved, before)) {
          const fields = Object.fromEntries(Object.entries(saved).filter(([, value]) => value !== undefined));
          port.writeGeometry({ ...before, ...fields });
        }
      }
      if (Object.hasOwn(panels, id) && port.read() !== panels[id]) port.write(panels[id]);
    }
  } finally {
    writing = false;
  }
  return current();
}

export const useLayouts = create<State>((set, get) => {
  const put = (kept: Kept, presentation?: ReturnType<typeof current>) => {
    set({ kept, ...presentation });
    if (get().unreadable !== null) return;
    set({ notKept: !keep(kept) });
  };
  const loaded = load();
  return {
    kept: loaded.kept,
    unreadable: loaded.unreadable,
    notKept: false,
    startOver: () => {
      const { unreadable, kept } = get();
      if (unreadable === null) return;
      try {
        localStorage.setItem(`${UNREADABLE_KEY}.${Date.now()}`, unreadable);
      } catch (problem) {
        console.error("[ERROR] the unreadable layouts could not be put aside, so they are left in place:", problem);
        set({ notKept: true });
        return;
      }
      set({ unreadable: null, notKept: !keep(kept) });
    },
    keepAgain: () => {
      const { unreadable, kept } = get();
      if (unreadable !== null) return;
      set({ notKept: !keep(kept) });
    },
    now: {},
    apply: (id) => {
      const { kept } = get();
      const saved = snapshotOf(kept, id);
      if (!saved) return;
      const before = readAll();
      const changes = differs(saved.panels, before.panels, saved.geometry, before.geometry);
      put({ ...kept, active: id }, writeAll(saved));
      if (!changes) return;
      offerUndo({
        words: { key: "frame.layout.applied" },
        undo: () => {
          const now = get().kept;
          put({ ...now, active: snapshotOf(now, kept.active) ? kept.active : BUILT_IN_ID }, writeAll(before, true));
        },
      });
    },
    restore: () => {
      const { kept } = get();
      const saved = kept.custom.find((layout) => layout.id === kept.active);
      if (saved) set(writeAll(saved));
    },
    saveAs: (name) => {
      const { kept } = get();
      if (nameProblem(kept, name)) return;
      put(withAdded(kept, { id: crypto.randomUUID(), name: cleanName(name), ...readAll() }));
    },
    save: () => {
      const { kept } = get();
      const before = kept.custom.find((layout) => layout.id === kept.active);
      if (!before) return;
      put(withSaved(kept, { id: before.id, name: before.name, ...readAll() }));
      offerUndo({ words: { key: "frame.layout.saved", values: { name: before.name } }, undo: () => put(withSaved(get().kept, before)) });
    },
    revert: () => {
      const { kept } = get();
      const saved = snapshotOf(kept, kept.active);
      if (!saved) return;
      const before = readAll();
      if (!differs(saved.panels, before.panels, saved.geometry, before.geometry)) return;
      set(writeAll(saved));
      offerUndo({ words: { key: "frame.layout.reverted" }, undo: () => set(writeAll(before, true)) });
    },
    remove: (id) => {
      const { kept } = get();
      const gone = kept.custom.find((layout) => layout.id === id);
      if (!gone) return;
      const at = kept.custom.indexOf(gone);
      put(without(kept, id));
      offerUndo({
        words: { key: "frame.layout.removed", values: { name: gone.name } },
        undo: () => {
          const now = get().kept;
          const custom = [...now.custom];
          custom.splice(Math.min(at, custom.length), 0, gone);
          put({ custom, active: kept.active === id ? id : now.active });
        },
      });
    },
  };
});

/** Gives the layouts a panel to open and close. Returns the function that takes it away again. */
export function registerPanel(port: PanelPort): () => void {
  ports.set(port.id, port);
  const tell = () => {
    if (!writing) useLayouts.setState(current());
  };
  const stop = port.subscribe(tell);
  tell();
  return () => {
    stop();
    if (ports.get(port.id) === port) ports.delete(port.id);
    tell();
  };
}


/** Switches to the layout of a slot (1 is the studio's own): what Alt+1…4 run. False when the slot is empty. */
export function applyLayoutSlot(slot: number): boolean {
  const id = slotId(useLayouts.getState().kept, slot);
  if (!id) return false;
  useLayouts.getState().apply(id);
  return true;
}

/** The key of a slot as the key table holds it now (SCREENS section 18 gives Alt+1…4). */
export const slotKeys = (slot: number): string => keyLabel(`layout-${slot}`);
