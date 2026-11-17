import { useTranslation } from "react-i18next";
import type { Command } from "../../lib/commands";
import { consentOfSet, membersOf, recommendedSet } from "./familiesLogic";
import { useFamilies } from "./familiesStore";

/** The palette commands of the catalogue of families: the recommended set in one step, every set that lacks files, and the refresh. */
export function useFamilyCommands(group: string): Command[] {
  const { t } = useTranslation();
  const overview = useFamilies((s) => s.overview);
  const refreshing = useFamilies((s) => s.refreshing);
  const recommended = overview ? recommendedSet(overview) : null;
  const lacking = overview ? overview.sets.filter((set) => !set.complete && set.missing.length > 0) : [];
  const ask = (setId: string) => {
    const set = overview?.sets.find((one) => one.id === setId);
    if (overview && set) useFamilies.getState().ask(consentOfSet(overview, set, membersOf(overview, set)));
  };
  return [
    {
      id: "families-install-recommended", label: t("models.families.commandRecommended"), group,
      disabled: !recommended || recommended.complete || recommended.missing.length === 0, run: () => { if (recommended) ask(recommended.id); },
    },
    ...lacking.map((set) => ({ id: `families-install-${set.id}`, label: t("models.families.installSetCommand", { name: set.name }), group, run: () => ask(set.id) })),
    { id: "families-refresh", label: t("models.families.refresh"), group, disabled: refreshing || !overview || overview.offline, run: () => { void useFamilies.getState().refresh(); } },
  ];
}
