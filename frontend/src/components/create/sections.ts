import type { ComponentType } from "react";
import type { ParseKeys } from "i18next";
import { create } from "zustand";
import type { ModelCard, Recipe } from "../../lib/art";
import type en from "../../locales/en.json";
import { canSwitchSection, sectionEnabled, type SectionSwitches } from "./form/sectionSwitches";

/** A text of the window by its key: a section returns keys, the form words them in the window's language. */
export type Words = { key: ParseKeys; values?: Record<string, string | number> };

/** The name of a section in the panel is the text `create.layer.<id>`, present in all six languages. */
export type SectionId = keyof typeof en.create.layer;

export type Fix = { words: Words; run: () => void };

/** One line of the notice of a model switch; `fields` are the names of the values it lists, worded by the notice as `{{names}}`. */
export type SwitchLine = Words & { fields?: ({ key: ParseKeys } | { text: string })[] };

/** What a section did to its own state when the model changed: the lines for the one notice and the way to take it back. */
export type SwitchChange = { lines: SwitchLine[]; undo: () => void };

/** What stops or spoils a launch, with the fix one click can make; a problem with several ways out lists the rest in `more`. */
export type Problem = { id: string; words: Words; blocks: boolean; fix?: Fix; more?: Fix[] };

/**
 * One section of the request form (LoRA, references, style...). A section lives in its own folder
 * `sections/<id>/index.ts`, keeps its state in its own store and is known to the form only through this.
 * A section module reads `createStore` only inside functions, never while the module is evaluated.
 */
export type Section = {
  id: SectionId;
  /** Place in the panel: a lower number stands higher. */
  order: number;
  /** Adds the section's part to the recipe being sent; a section that is off returns the recipe as it came. `typed` is the prompt before any section rewrote it. */
  contribute: (recipe: Recipe, model: ModelCard, typed?: string) => Recipe;
  /** The line of the closed section; null while the section is off. */
  summary: (model: ModelCard | undefined) => Words | null;
  /** True while the section differs from its defaults: the form marks it with a dot. */
  changed: () => boolean;
  problems: (model: ModelCard | undefined) => Problem[];
  /** Takes the section's part back from the recipe of a past work; a recipe without that part switches it off. */
  recall: (recipe: Recipe) => void;
  /** Puts the section in line with the model the form has just moved to; null when nothing changed. Its undo is run before the model is put back. */
  onModelSwitch?: (model: ModelCard | undefined) => SwitchChange | null;
  Body: ComponentType<{ model: ModelCard | undefined }>;
};

const found = import.meta.glob<{ section: Section }>("./sections/*/index.ts", { eager: true });

export const SECTIONS: Section[] = Object.values(found)
  .map((module) => module.section)
  .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

/**
 * Counts the changes of every section: the form asks the plan again and redraws its summaries on each `revision`;
 * `shown` counts what changes only what the form shows (a plan a section asked for itself), so it asks nothing again.
 */
export const useSections = create<{
  revision: number;
  shown: number;
  asked: { id: SectionId; at: number } | null;
  switches: SectionSwitches;
}>(() => ({ revision: 0, shown: 0, asked: null, switches: {} }));

export function toggleSection(id: SectionId, model: ModelCard | undefined): void {
  if (!canSwitchSection(id, model)) return;
  useSections.setState((state) => ({
    switches: { ...state.switches, [id]: { enabled: !sectionEnabled(state.switches, id, model) } },
    revision: state.revision + 1,
  }));
}

/** Asks the panel to open a section and bring it into view: an entry point elsewhere on the screen leads there. */
export const openSection = (id: SectionId) => useSections.setState((state) => ({ asked: { id, at: (state.asked?.at ?? 0) + 1 } }));

/** A section calls this after any change of its state; `store.subscribe(touchSections)` does it for a store. */
export const touchSections = () => useSections.setState((state) => {
  const switches = { ...state.switches };
  for (const section of SECTIONS) {
    if (switches[section.id] && !section.changed()) delete switches[section.id];
  }
  return { revision: state.revision + 1, switches };
});

/** A section calls this when only its words or problems changed, not what goes into the recipe. */
export const touchShown = () => useSections.setState((state) => ({ shown: state.shown + 1 }));

export function contributed(recipe: Recipe, model: ModelCard, sections: Section[] = SECTIONS): Recipe {
  const typed = recipe.prompt ?? "";
  const { switches } = useSections.getState();
  return sections.reduce((made, section) => sectionEnabled(switches, section.id, model) ? section.contribute(made, model, typed) : made, recipe);
}

export function problemsOf(model: ModelCard | undefined, sections: Section[] = SECTIONS): Problem[] {
  const { switches } = useSections.getState();
  return sections.filter((section) => sectionEnabled(switches, section.id, model)).flatMap((section) => section.problems(model));
}

export function recallSections(recipe: Recipe, sections: Section[] = SECTIONS): void {
  for (const section of sections) section.recall(recipe);
  useSections.setState((state) => {
    const switches = { ...state.switches };
    for (const section of sections) delete switches[section.id];
    return { switches, revision: state.revision + 1 };
  });
}

/** What every section changed for the model the form has moved to. */
export function switchSections(model: ModelCard | undefined, sections: Section[] = SECTIONS): SwitchChange[] {
  return sections.flatMap((section) => section.onModelSwitch?.(model) ?? []);
}
