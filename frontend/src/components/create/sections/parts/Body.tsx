import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import type { ModelCard } from "../../../../lib/art";
import { fmtBytes } from "../../../../lib/format";
import { engineBytes, engineNeed, familyOf, leastGb, slotChoices, wantedOf } from "../../../models/familiesLogic";
import { useFamilies } from "../../../models/familiesStore";
import { CatalogueState, CompatPlate, FitBadge, PartsList } from "../../../models/FamilyBits";

export default function Body({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const overview = useFamilies((s) => s.overview);
  const phase = useFamilies((s) => s.phase);
  const chosen = useFamilies((s) => (model ? s.quants[model.family] ?? null : null));
  const family = familyOf(overview, model?.family);
  const engine = useFamilies((s) => (family ? engineBytes(engineNeed(family, s.cards, s.components)) : 0));
  if (!model) return <p className="cr-note">{t("create.noModel")}</p>;
  if (model.place !== "local") return null;
  if (!family) return phase === "ready" ? <p className="cr-note">{t("create.parts.unlisted", { name: model.name })}</p> : <CatalogueState />;
  const wanted = wantedOf(family, chosen);
  const gb = leastGb(family.memory_min_bytes);
  const fit = wanted.variant?.fit ?? family.pick?.fit ?? null;
  const choices = slotChoices(family);
  return (
    <div className="fm-fit">
      <CatalogueState />
      <div className="fm-fit-line">
        <CompatPlate state={family.compat.state} text={family.compat.text} />
        {fit && <FitBadge fit={fit} title={family.pick?.text} />}
        {gb !== null && <span className="cr-muted">{t("models.families.memory", { gb })}</span>}
      </div>
      {family.pick && <p className="cr-note">{family.pick.text}</p>}
      <PartsList files={wanted.files} />
      {wanted.exact && choices.map((choice) => (
        <p key={choice.slot} className="cr-note">{choice.taken
          ? t("models.families.choices", { slot: choice.label, taken: choice.taken.name, others: choice.others.map((file) => file.name).join(", ") })
          : t("models.families.choicesNone", { slot: choice.label, others: choice.others.map((file) => file.name).join(", ") })}</p>
      ))}
      {!wanted.exact && <p className="cr-note">{t("models.families.partsPending")}</p>}
      {wanted.missing.length > 0 && (
        <button type="button" className="cr-chip" onClick={() => useFamilies.getState().askFamily(family.id)}>
          <Download size={14} />{t(wanted.exact ? "models.families.getAll" : "models.families.getAllLeast", { size: fmtBytes(wanted.missingBytes + engine) })}
        </button>
      )}
    </div>
  );
}
