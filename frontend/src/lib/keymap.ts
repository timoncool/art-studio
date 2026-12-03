/** The keys of the studio by area (SCREENS.md, section 18), the rules that choose an action for a key, and the checks of a new key. No DOM here. */

export const AREAS = ["everywhere", "feed", "prompt", "viewer", "canvas", "pose", "library", "models", "scenarios", "training", "queue"] as const;
export type AreaId = (typeof AREAS)[number];

/** `live`: a handler of the window reads this action's keys now; the others are kept and checked, and take effect when their screen reads the table. */
export type ActionDef = { id: string; area: AreaId; keys: readonly string[]; live?: true };

const a = (area: AreaId, id: string, keys: readonly string[], live?: true): ActionDef => ({ id, area, keys, ...(live ? { live } : {}) });

export const ACTIONS: readonly ActionDef[] = [
  a("everywhere", "palette", ["Ctrl+K"], true),
  a("everywhere", "projects", ["Ctrl+P"], true),
  a("everywhere", "settings", ["Ctrl+,"], true),
  a("everywhere", "help", ["F1"], true),
  a("everywhere", "work", ["F11"]),
  a("everywhere", "undo", ["Ctrl+Z"], true),
  a("everywhere", "redo", ["Ctrl+Shift+Z"]),
  a("everywhere", "section-home", ["Ctrl+1"], true),
  a("everywhere", "section-create", ["Ctrl+2"], true),
  a("everywhere", "section-edit", ["Ctrl+3"]),
  a("everywhere", "section-library", ["Ctrl+4"], true),
  a("everywhere", "section-models", ["Ctrl+5"], true),
  a("everywhere", "section-training", ["Ctrl+6"], true),
  a("everywhere", "section-scenarios", ["Ctrl+7"], true),
  a("everywhere", "section-plugins", ["Ctrl+8"], true),
  a("everywhere", "layout-1", ["Alt+1"], true),
  a("everywhere", "layout-2", ["Alt+2"], true),
  a("everywhere", "layout-3", ["Alt+3"], true),
  a("everywhere", "layout-4", ["Alt+4"], true),
  a("everywhere", "fullscreen", ["F10"], true),
  a("everywhere", "shortcuts", ["?"], true),
  a("everywhere", "scale-up", ["Ctrl++", "Ctrl+="], true),
  a("everywhere", "scale-down", ["Ctrl+-", "Ctrl+_"], true),
  a("everywhere", "scale-reset", ["Ctrl+0"], true),

  a("feed", "create-go", ["Ctrl+Enter"], true),
  a("feed", "create-first", ["Ctrl+Shift+Enter"], true),
  a("feed", "create-elsewhere", ["Ctrl+Alt+Enter"]),
  a("feed", "feed-cancel", ["Shift+X"]),
  a("feed", "feed-to-prompt", ["Alt+A"]),
  a("feed", "feed-search", ["/"], true),
  a("feed", "feed-prev", ["ArrowUp", "ArrowLeft"], true),
  a("feed", "feed-next", ["ArrowDown", "ArrowRight"], true),
  a("feed", "feed-mark", ["Space"], true),
  a("feed", "feed-open", ["Enter"], true),
  a("feed", "feed-pin", ["I"]),
  a("feed", "feed-to-canvas", ["E"], true),
  a("feed", "create-upscale", ["U"], true),
  a("feed", "create-vary", ["V"], true),
  a("feed", "create-compare", ["G"], true),
  a("feed", "feed-delete", ["Delete"], true),
  a("feed", "feed-paste", ["Ctrl+V"]),
  a("feed", "feed-first", ["Home"], true),
  a("feed", "feed-last", ["End"], true),
  a("feed", "feed-select-all", ["Ctrl+A"], true),
  a("feed", "feed-clear-selection", ["Escape"], true),

  a("prompt", "prompt-create", ["Ctrl+Enter"], true),
  a("prompt", "create-feed-prompt-older", ["Alt+ArrowUp"], true),
  a("prompt", "create-feed-prompt-newer", ["Alt+ArrowDown"], true),
  a("prompt", "prompt-lora", ["Alt+L"], true),
  a("prompt", "prompt-attach", ["@"]),
  a("prompt", "prompt-voice", ["Ctrl+Shift+M"]),
  a("prompt", "prompt-paste", ["Ctrl+V"]),

  a("viewer", "viewer-back", ["Escape"]),
  a("viewer", "viewer-prev", ["ArrowLeft"], true),
  a("viewer", "viewer-next", ["ArrowRight"], true),
  a("viewer", "viewer-actual", ["1"], true),
  a("viewer", "viewer-fit", ["F"], true),
  a("viewer", "viewer-zoom-in", ["+"], true),
  a("viewer", "viewer-zoom-out", ["-"], true),
  a("viewer", "viewer-compare", ["C"], true),
  a("viewer", "viewer-original", ["\\"], true),
  a("viewer", "viewer-strip", ["T"], true),
  a("viewer", "viewer-panel", ["I"], true),
  a("viewer", "viewer-select-object", ["S"]),
  a("viewer", "viewer-to-canvas", ["E"], true),
  a("viewer", "viewer-upscale", ["U"], true),
  a("viewer", "viewer-vary", ["V"], true),
  a("viewer", "viewer-recompute", ["Ctrl+I"]),
  a("viewer", "viewer-repeat-all", ["Shift+A"], true),
  a("viewer", "viewer-repeat-no-seed", ["Shift+R"], true),
  a("viewer", "viewer-repeat-prompt", ["Shift+P"], true),
  a("viewer", "viewer-repeat-seed", ["Shift+S"], true),
  a("viewer", "viewer-repeat-size", ["Shift+D"], true),

  a("canvas", "tool-move", ["V"]),
  a("canvas", "tool-hand", ["H"]),
  a("canvas", "tool-select-object", ["S"]),
  a("canvas", "tool-marquee", ["M"]),
  a("canvas", "tool-lasso", ["L"]),
  a("canvas", "tool-by-color", ["W"]),
  a("canvas", "tool-brush", ["B"]),
  a("canvas", "tool-eraser", ["E"]),
  a("canvas", "tool-fill", ["G"]),
  a("canvas", "tool-shapes", ["U"]),
  a("canvas", "tool-text", ["T"]),
  a("canvas", "tool-eyedropper", ["I"]),
  a("canvas", "tool-patch", ["J"]),
  a("canvas", "tool-sketch", ["K"]),
  a("canvas", "tool-adjust", ["O"]),
  a("canvas", "tool-restore", ["Y"]),
  a("canvas", "tool-frame", ["C"]),
  a("canvas", "tool-frame-mode", ["Shift+C"]),
  a("canvas", "tool-guides", ["A"]),
  a("canvas", "tool-area", ["F"]),
  a("canvas", "tool-pose", ["P"]),
  a("canvas", "tool-angle", ["Shift+R"]),
  a("canvas", "canvas-swap-colors", ["X"]),
  a("canvas", "canvas-reset-colors", ["D"]),
  a("canvas", "canvas-brush-smaller", ["["]),
  a("canvas", "canvas-brush-larger", ["]"]),
  a("canvas", "canvas-pan", ["Space"]),
  a("canvas", "canvas-original", ["\\"]),
  a("canvas", "canvas-preview", ["Z"]),
  a("canvas", "canvas-swap-layers", ["Q"]),
  a("canvas", "canvas-transform", ["Ctrl+T"]),
  a("canvas", "canvas-layer-new", ["Ctrl+J"]),
  a("canvas", "canvas-group", ["Ctrl+G"]),
  a("canvas", "canvas-merge-down", ["Ctrl+E"]),
  a("canvas", "canvas-select-all", ["Ctrl+A"]),
  a("canvas", "canvas-select-none", ["Ctrl+D"]),
  a("canvas", "canvas-select-invert", ["Ctrl+Shift+I"]),
  a("canvas", "canvas-frame-layers", ["Shift+N"]),
  a("canvas", "canvas-frame-masks", ["Shift+B"]),
  a("canvas", "canvas-paste", ["Ctrl+V"]),
  a("canvas", "canvas-fit", ["Ctrl+0"], true),
  a("canvas", "canvas-actual", ["Ctrl+Alt+0"], true),
  a("canvas", "canvas-recompute", ["Ctrl+I"]),
  a("canvas", "canvas-run", ["Ctrl+Enter"]),
  a("canvas", "canvas-run-elsewhere", ["Ctrl+Alt+Enter"]),
  a("canvas", "canvas-accept", ["Enter"]),
  a("canvas", "canvas-bar-focus", ["Tab"]),
  a("canvas", "canvas-deselect", ["Escape"]),
  a("canvas", "canvas-tab-next", ["Ctrl+Tab"], true),
  a("canvas", "canvas-tab-prev", ["Ctrl+Shift+Tab"], true),

  a("pose", "pose-pose", ["1"]),
  a("pose", "pose-move", ["2"]),
  a("pose", "pose-rotate", ["3"]),
  a("pose", "pose-camera-to-view", ["Ctrl+Shift+F"]),
  a("pose", "pose-save", ["Enter"]),
  a("pose", "pose-cancel", ["Escape"]),

  a("library", "library-favourite", ["F"], true),
  a("library", "library-search", ["/"], true),
  a("library", "library-delete", ["Delete"], true),
  a("library", "library-rate-1", ["1"]),
  a("library", "library-rate-2", ["2"]),
  a("library", "library-rate-3", ["3"]),
  a("library", "library-rate-4", ["4"]),
  a("library", "library-rate-5", ["5"]),
  a("library", "library-rate-clear", ["0"]),
  a("library", "library-adult", ["N"]),
  a("library", "library-to-delete", ["X"]),
  a("library", "library-blur", ["B"]),

  a("models", "models-search", ["/"], true),
  a("models", "models-up", ["ArrowUp"], true),
  a("models", "models-down", ["ArrowDown"], true),
  a("models", "models-left", ["ArrowLeft"], true),
  a("models", "models-right", ["ArrowRight"], true),
  a("models", "models-mark", ["Space"], true),
  a("models", "models-open", ["Enter"], true),
  a("models", "models-download", ["Ctrl+Enter"], true),
  a("models", "models-delete", ["Delete"], true),
  a("models", "models-select-all", ["Ctrl+A"], true),
  a("models", "models-several", ["B"], true),

  a("scenarios", "scenarios-step-prev", ["ArrowUp"]),
  a("scenarios", "scenarios-step-next", ["ArrowDown"]),
  a("scenarios", "scenarios-order-up", ["Alt+ArrowUp"]),
  a("scenarios", "scenarios-order-down", ["Alt+ArrowDown"]),
  a("scenarios", "scenarios-run-step", ["Shift+Enter"]),
  a("scenarios", "scenarios-run-all", ["Ctrl+Enter"]),
  a("scenarios", "scenarios-delete-step", ["Delete"]),

  a("training", "training-start", ["Ctrl+Enter"]),
  a("training", "training-stop", ["Shift+X"]),
  a("training", "training-save", ["Ctrl+S"]),

  a("queue", "queue-prev", ["ArrowUp"]),
  a("queue", "queue-next", ["ArrowDown"]),
  a("queue", "queue-order-up", ["Alt+ArrowUp"]),
  a("queue", "queue-order-down", ["Alt+ArrowDown"]),
  a("queue", "queue-stop", ["Shift+X"]),
  a("queue", "queue-open", ["Enter"]),
];

/** What the library takes over from the feed: all of it but the creating ("everything of the feed row except creating"). */
const LIBRARY_SKIPS: ReadonlySet<string> = new Set(["create-go", "create-first", "create-elsewhere", "feed-search", "feed-delete"]);
const BY_ID = new Map(ACTIONS.map((def) => [def.id, def]));

export const actionOf = (id: string): ActionDef | undefined => BY_ID.get(id);

/** The action of a known id; an id that is not in the table is a defect of the caller. */
export function mustAction(id: string): ActionDef {
  const def = BY_ID.get(id);
  if (!def) throw new Error(`unknown action ${id}`);
  return def;
}

/** Per action, the keys the person set; an action not in it keeps its defaults. */
export type Overrides = Readonly<Record<string, readonly string[]>>;

export const keysIn = (def: ActionDef, overrides: Overrides): readonly string[] => overrides[def.id] ?? def.keys;

/** Every area in which the action's keys are heard: its own, the library for the feed's, all of them for "everywhere". */
export function areasOf(def: ActionDef): readonly AreaId[] {
  if (def.area === "everywhere") return AREAS;
  if (def.area === "feed" && !LIBRARY_SKIPS.has(def.id)) return ["feed", "library"];
  return [def.area];
}

/** The actions in effect in an area: its own, those it takes over, and the ones of "everywhere". */
export function actionsIn(area: AreaId): readonly ActionDef[] {
  return ACTIONS.filter((def) => areasOf(def).includes(area));
}

export type Conflicts = { red: readonly ActionDef[]; yellow: readonly ActionDef[] };

/** Pairs that may share a key although both are heard in one area: the area's own action wins there (`resolveKey`), the other one acts everywhere else. */
const AREA_WINS: ReadonlySet<string> = new Set(["scale-reset|canvas-fit"]);
const areaWins = (a: string, b: string): boolean => AREA_WINS.has(`${a}|${b}`) || AREA_WINS.has(`${b}|${a}`);

/** Who else holds the key. Red: another action in an area where this one is also heard, so one press would be two things. Yellow: the same key in an area apart from this action's, which is allowed. */
export function conflictsOf(id: string, combo: string, overrides: Overrides): Conflicts {
  const mine = BY_ID.get(id);
  if (!mine) return { red: [], yellow: [] };
  const mineAreas = areasOf(mine);
  const red: ActionDef[] = [];
  const yellow: ActionDef[] = [];
  for (const other of ACTIONS) {
    if (other.id === id || !keysIn(other, overrides).includes(combo)) continue;
    (areasOf(other).some((area) => mineAreas.includes(area)) && !areaWins(id, other.id) ? red : yellow).push(other);
  }
  return { red, yellow };
}

/** A key pressed alone, the way text is typed: it stays silent while a text field has the focus. Ctrl or Alt chords and the F keys are not. */
export function isPlainKey(combo: string): boolean {
  if (/^F\d{1,2}$/.test(combo.split("+").pop() ?? "")) return false;
  return !combo.split("+").slice(0, -1).some((part) => part === "Ctrl" || part === "Alt");
}

/** A plain key for an action of the prompt field cannot act there: the letter is typed text. `prompt-attach` is the exception, its key is the text that opens the list. */
export function typedInField(def: ActionDef, combo: string): boolean {
  return def.area === "prompt" && def.id !== "prompt-attach" && isPlainKey(combo);
}

/** "Everywhere" holds Ctrl and Alt chords and the F keys (section 18): a plain key would be typed into every field. A plain key of the action's own defaults (`?`) stays allowed. */
export function plainEverywhere(def: ActionDef, combo: string): boolean {
  return def.area === "everywhere" && isPlainKey(combo) && !def.keys.includes(combo);
}

export type Focus = { area: AreaId; typing: boolean };

/** The action a key press runs: the focused area's own win over "everywhere"; a plain key is silent while typing. `available` says whether the action has a handler now. */
export function resolveKey(combo: string, focus: Focus, overrides: Overrides, available: (id: string) => boolean): ActionDef | null {
  if (focus.typing && isPlainKey(combo)) return null;
  const heard = actionsIn(focus.area).filter((def) => keysIn(def, overrides).includes(combo) && available(def.id));
  return heard.find((def) => def.area !== "everywhere") ?? heard[0] ?? null;
}

/** A key as it is printed: arrows and the named keys by their signs. */
export function showKey(combo: string): string {
  return combo.replace(/ArrowUp/g, "↑").replace(/ArrowDown/g, "↓").replace(/ArrowLeft/g, "←").replace(/ArrowRight/g, "→")
    .replace(/Escape/g, "Esc").replace(/Delete/g, "Del");
}

/** Whether a keys text from storage is a table of overrides: ids of the table, each with one to four keys. */
export function parseOverrides(raw: string): Overrides {
  const data: unknown = JSON.parse(raw);
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error("not a table of keys");
  const out: Record<string, string[]> = {};
  for (const [id, keys] of Object.entries(data)) {
    if (!BY_ID.has(id)) throw new Error(`unknown action ${id}`);
    if (!Array.isArray(keys) || keys.length > 4 || !keys.every((key) => typeof key === "string" && key.length > 0)) throw new Error(`bad keys of ${id}`);
    out[id] = keys as string[];
  }
  return out;
}

/** The commands of the palette that the words match, by name, group or key; the order is kept. */
export function filterCommands<T extends { label: string; group: string; disabled?: boolean }>(commands: readonly T[], query: string, keysOfCommand: (command: T) => string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return commands.filter((c) => !c.disabled && words.every((w) => `${c.label} ${c.group} ${keysOfCommand(c)}`.toLowerCase().includes(w)));
}
