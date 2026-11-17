import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../lib/art";
import { useCommands } from "../../lib/commands";
import { ASSETS_CHANGED, useChanged } from "../../lib/mcpBridge";
import { familyOf, leastGb, wantedOf } from "../models/familiesLogic";
import { useFamilies } from "../models/familiesStore";
import { CatalogueState, ConsentDialog, FitBadge, InstallTrouble } from "../models/FamilyBits";

/** Under the model's name: how it stands on this card and how much memory it asks for. The question before its missing parts are fetched and the palette commands of the parts live here too. */
export default function ModelFit({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const overview = useFamilies((s) => s.overview);
  const phase = useFamilies((s) => s.phase);
  const chosen = useFamilies((s) => (model ? s.quants[model.family] ?? null : null));
  useEffect(() => { if (phase === "idle") void useFamilies.getState().load(); }, [phase]);
  useChanged(ASSETS_CHANGED, () => { void useFamilies.getState().load(); });
  const family = familyOf(overview, model?.family);
  const wanted = family ? wantedOf(family, chosen) : null;
  const lacking = !!wanted && wanted.missing.length > 0;
  const group = t("palette.groups.create");
  useCommands("create-parts", [
    {
      id: "parts-install-missing", label: t("create.parts.command"), group, disabled: !family || !lacking,
      run: () => { if (family) useFamilies.getState().askFamily(family.id); },
    },
  ]);
  const gb = family ? leastGb(family.memory_min_bytes) : null;
  const fit = wanted?.variant?.fit ?? family?.pick?.fit ?? null;
  return (
    <>
      {model && !family && <CatalogueState />}
      {model && family && fit && (
        <small className="fm-fit-line">
          <FitBadge fit={fit} title={family.pick?.text} />
          {gb !== null && <span>{t("models.families.memory", { gb })}</span>}
          {wanted && lacking && <span className="bad">{t("create.parts.lacks", { files: wanted.missing.length })}</span>}
        </small>
      )}
      <ConsentDialog onStarted={() => undefined} />
      <InstallTrouble />
    </>
  );
}
