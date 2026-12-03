import type { SectionId } from "../sections";
import type { ModelCard } from "../../../lib/art";

export type SectionSwitches = Partial<Record<SectionId, { enabled: boolean }>>;

// Parts validates setup, Style also owns prompt validation, and Grid owns its launch-mode switch.
const fixedSections = new Set<SectionId>(["parts", "style", "grid"]);

export const canSwitchSection = (id: SectionId, model: ModelCard | undefined): boolean =>
  !fixedSections.has(id) && !(id === "references" && model?.caps?.required_reference);

export const sectionEnabled = (switches: SectionSwitches, id: SectionId, model: ModelCard | undefined): boolean =>
  !canSwitchSection(id, model) || switches[id]?.enabled !== false;
