/** How the header's items are shown at a width of the window: with their words, as icons, or inside the "more" menu.
 * The width is the header's own, in CSS pixels, so the interface scale narrows it as a smaller window does. */
export type HeaderLevel = "full" | "compact" | "tight" | "narrow";
export type Shown = "words" | "icon" | "menu";
export type HeaderItem = "version" | "layouts" | "monitor" | "news" | "shortcuts" | "help" | "settings";

/** Below this width buttons lose their words. */
export const COMPACT_BELOW = 1280;
/** Below this width the rare items go into the "more" menu (SCREENS section 16). */
export const TIGHT_BELOW = 1100;
/** Below this width the header can wrap and keeps only the palette in the command group. */
export const NARROW_BELOW = 640;

export function headerLevel(width: number): HeaderLevel {
  if (width < NARROW_BELOW) return "narrow";
  if (width < TIGHT_BELOW) return "tight";
  return width < COMPACT_BELOW ? "compact" : "full";
}

const PLACES: Record<HeaderLevel, Record<HeaderItem, Shown | null>> = {
  full: { version: "words", layouts: "words", monitor: "words", news: "icon", shortcuts: "icon", help: "icon", settings: "icon" },
  compact: { version: null, layouts: "icon", monitor: "icon", news: "icon", shortcuts: "icon", help: "icon", settings: "icon" },
  tight: { version: null, layouts: "icon", monitor: "icon", news: "icon", shortcuts: "icon", help: "menu", settings: "menu" },
  narrow: { version: null, layouts: "icon", monitor: "icon", news: "menu", shortcuts: "menu", help: "menu", settings: "menu" },
};

/** Where an item of the header is at this level; null: not shown at all. */
export const placeOf = (level: HeaderLevel, item: HeaderItem): Shown | null => PLACES[level][item];

/** The items the "more" menu holds at this level, in the header's order. */
export const inMenu = (level: HeaderLevel): HeaderItem[] =>
  (Object.keys(PLACES[level]) as HeaderItem[]).filter((item) => PLACES[level][item] === "menu");

/** The rail of sections: icons with their words, or icons alone. */
export type RailChoice = "auto" | "words" | "icons";
/** Below this width of the window the rail shows icons alone unless a person chose otherwise (SCREENS section 16). */
export const RAIL_ICONS_BELOW = 1440;

export function railShowsWords(width: number, choice: RailChoice): boolean {
  if (choice === "auto") return width >= RAIL_ICONS_BELOW;
  return choice === "words";
}
