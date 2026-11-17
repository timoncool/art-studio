import { useTranslation } from "react-i18next";
import type { Command } from "../../lib/commands";
import { applySettings } from "./applySettings";
import { recommendedSet, usableCard } from "./familiesLogic";
import { useFamilies } from "./familiesStore";

/** The palette commands of the catalogue of families: the recommended set in one step, every set that lacks files, the settings of an installed model, and the refresh. `show` brings the sets into view first. */
export function useFamilyCommands(group: string, show: () => void): Command[] {
  const { t } = useTranslation();
  const overview = useFamilies((s) => s.overview);
  const cards = useFamilies((s) => s.cards);
  const refreshing = useFamilies((s) => s.refreshing);
  const recommended = overview ? recommendedSet(overview) : null;
  const lacking = overview ? overview.sets.filter((set) => !set.complete && set.missing.length > 0) : [];
  const ask = (setId: string) => {
    show();
    useFamilies.getState().askSet(setId);
  };
  return [
    {
      id: "families-install-recommended", label: t("models.families.commandRecommended"), group,
      disabled: !recommended || recommended.complete || recommended.missing.length === 0, run: () => { if (recommended) ask(recommended.id); },
    },
    ...lacking.map((set) => ({ id: `families-install-${set.id}`, label: t("models.families.installSetCommand", { name: set.name }), group, run: () => ask(set.id) })),
    ...(overview ? overview.families.filter((family) => usableCard(family, cards)).map((family) => ({
      id: `families-apply-${family.id}`, label: t("models.families.applyCommand", { name: family.name }), group, run: () => { applySettings(family); },
    })) : []),
    { id: "families-refresh", label: t("models.families.refresh"), group, disabled: refreshing || !overview || overview.offline, run: () => { void useFamilies.getState().refresh(); } },
  ];
}
