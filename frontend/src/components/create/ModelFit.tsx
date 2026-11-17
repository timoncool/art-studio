import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../lib/art";
import { useCommands } from "../../lib/commands";
import { ASSETS_CHANGED, useChanged } from "../../lib/mcpBridge";
import { consentOfFamily, familyOf, leastGb } from "../models/familiesLogic";
import { useFamilies } from "../models/familiesStore";
import { ConsentDialog, FitBadge } from "../models/FamilyBits";

/** Under the model's name: how it stands on this card and how much memory it asks for. The question before its missing parts are fetched and the palette commands of the parts live here too. */
export default function ModelFit({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const overview = useFamilies((s) => s.overview);
  const phase = useFamilies((s) => s.phase);
  const chosen = useFamilies((s) => (model ? s.quants[model.family] ?? null : null));
  useEffect(() => { if (phase === "idle") void useFamilies.getState().load(); }, [phase]);
  useChanged(ASSETS_CHANGED, () => { void useFamilies.getState().load(); });
  const family = familyOf(overview, model?.family);
  const lacking = !!family && family.missing.length > 0;
  const group = t("palette.groups.create");
  useCommands("create-parts", [
    {
      id: "parts-install-missing", label: t("create.parts.command"), group, disabled: !overview || !family || !lacking,
      run: () => { if (overview && family) useFamilies.getState().ask(consentOfFamily(overview, family, chosen)); },
    },
  ]);
  if (!model || !family?.pick) return <ConsentDialog onStarted={() => undefined} />;
  const gb = leastGb(family.memory_min_bytes);
  return (
    <>
      <small className="fm-fit-line">
        <FitBadge fit={family.pick.fit} title={family.pick.text} />
        {gb !== null && <span>{t("models.families.memory", { gb })}</span>}
        {lacking && <span className="bad">{t("create.parts.lacks", { files: family.missing.length })}</span>}
      </small>
      <ConsentDialog onStarted={() => undefined} />
    </>
  );
}
