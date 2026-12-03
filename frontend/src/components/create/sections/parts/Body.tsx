import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import type { ModelCard } from "../../../../lib/art";
import { fmtBytes } from "../../../../lib/format";
import type { FamilyView } from "../../../../lib/families";
import { engineBytes, engineNeed, familyOf, fitOf, leastGb, slotChoices, wantedOf } from "../../../models/familiesLogic";
import { useFamilies } from "../../../models/familiesStore";
import { CatalogueState, PartsList } from "../../../models/FamilyBits";
import StatusLine from "../../../models/StatusLine";

function partChoicesOf(family: FamilyView) {
  return slotChoices(family).map((choice) => ({
    ...choice,
    taken: choice.taken?.presence === "unrecognised" ? null : choice.taken,
    others: choice.others.filter((file) => file.presence !== "unrecognised"),
  })).filter((choice) => choice.others.length > 0);
}

export default function Body({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const overview = useFamilies((s) => s.overview);
  const phase = useFamilies((s) => s.phase);
  const family = familyOf(overview, model?.family);
  const engine = useFamilies((s) => (family ? engineBytes(engineNeed(family, s.cards, s.components)) : 0));
  if (!model) return <p className="cr-note">{t("create.noModel")}</p>;
  if (model.place !== "local") return null;
  if (!family) return phase === "ready" ? <p className="cr-note">{t("create.parts.unlisted", { name: model.name })}</p> : <CatalogueState />;
  const wanted = wantedOf(family, null);
  const gb = leastGb(family.memory_min_bytes);
  const choices = partChoicesOf(family);
  return (
    <div className="fm-fit">
      <CatalogueState />
      <div className="fm-fit-line">
        <StatusLine view={fitOf(family, wanted.variant)} />
        {gb !== null && <span className="cr-muted">{t("models.families.memory", { gb })}</span>}
      </div>
      <PartsList files={wanted.files} />
      {family.blocking.map((part) => <p key={part.slot} className="cr-note bad">{t("create.parts.problem", { text: part.text })}</p>)}
      {choices.map((choice) => (
        <p key={choice.slot} className="cr-note">{choice.taken
          ? t("models.families.choices", { slot: choice.label, taken: choice.taken.name, others: choice.others.map((file) => file.name).join(", ") })
          : t("models.families.choicesNone", { slot: choice.label, others: choice.others.map((file) => file.name).join(", ") })}</p>
      ))}
      {wanted.missing.length > 0 && (
        <button type="button" className="cr-chip" onClick={() => useFamilies.getState().askFamily(family.id, undefined, true)}>
          <Download size={14} />{t("models.families.getAll", { size: fmtBytes(wanted.missingBytes + engine) })}
        </button>
      )}
    </div>
  );
}
