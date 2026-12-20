import { offerLabel } from "./cloudChoices";
import { Check, Cloud } from "lucide-react";
import { useFamilies } from "../models/familiesStore";
import { modelLabel, modelQuant } from "./modelLabel";
import { familyCoverUrl } from "../../lib/familyCovers";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../lib/art";
import { cardLacks, familyOf } from "../models/familiesLogic";
import { useCreate } from "./createStore";
import { isNotInstalled, unavailableKey } from "./modelDownload";
import { InstallBar, InstallButton, InstallConfirm } from "./ModelInstall";
import { useModelInstall } from "./useModelInstall";

export function ModelCover({ model }: { model: ModelCard | undefined }) {
  if (model?.place === "cloud") return <Cloud aria-hidden="true" size={22} />;
  const url = familyCoverUrl(model?.family, model?.id);
  return url ? <img className="cr-cover" src={url} alt="" /> : <span className="cr-model-mark" />;
}

export function QuantLine({ card, status, error, tip }: {
  card: ModelCard; status?: string | null; error?: boolean; tip?: string;
}) {
  const { t, i18n } = useTranslation();
  const quant = modelQuant(card);
  const family = useFamilies(s => familyOf(s.overview, card.family));
  const installed = quant && family
    ? family.variants.filter(one => one.installed && one.quant !== quant).map(one => one.quant)
    : [];
  const ready = card.place === "cloud" ? [
    card.family.startsWith("cloud:openrouter:") ? "OpenRouter" : card.engine_name || t("create.pick.cloud"),
    offerLabel(card, t, i18n.language),
    card.caps.create && t("create.cloudControls.text"),
    (card.caps.edit_by_words || card.caps.references > 0) && t("create.cloudControls.accepts"),
    card.caps.upscale && t("create.cloudControls.upscale"),
  ].filter(Boolean).join(" · ") : t("setup.installed");
  const detail = status ?? ready;
  const extra = installed.length ? `${t("models.families.onDisk")}: ${installed.join(", ")}` : null;
  const title = [quant && `${t("models.families.quant")}: ${quant}`, detail, extra, tip].filter(Boolean).join(" · ");
  return <small className={error ? "bad" : undefined} title={title}>
    {quant && <><strong className="mono cr-quant">{quant}</strong>{" · "}</>}
    {detail}
    {extra && <span className="cr-quant-extra">{extra}</span>}
  </small>;
}

const reloadModels = () => { void useCreate.getState().load(); };

export default function ModelList({ models, current, onPick }: { models: ModelCard[]; current: string | undefined; onPick: (id: string) => void }) {
  const { t } = useTranslation();
  const install = useModelInstall(reloadModels);

  const installable = (card: ModelCard) => {
    const view = install.view(card);
    const on = card.id === current;
    const names = !view.running && !view.paused && !view.failed ? cardLacks(card) : null;
    const lacks = names !== null ? t("models.families.lacks", { names }) : null;
    return (
      <div key={card.id} className={`cr-model dl${on ? " on" : ""}`}>
        <span className="cr-model-text">
          <button type="button" className="cr-model-who text-left" disabled={view.resolution?.kind !== "missing"}
            aria-pressed={on} aria-description={[modelQuant(card), view.line].filter(Boolean).join(" · ")} aria-label={t("create.pick.choose", { name: modelLabel(card, models) })} onClick={() => onPick(card.id)}>
            <ModelCover model={card} />
            <span className="cr-model-text">
              <b>{modelLabel(card, models)}</b>
              <QuantLine card={card} status={view.line} error={view.failed} tip={view.cause ?? lacks ?? undefined} />
            </span>
          </button>
          {view.running && <InstallBar pct={view.pct} />}
        </span>
        <InstallButton familyId={card.family} install={install} view={view} />
      </div>
    );
  };

  return (
    <div className="cr-models">
      <InstallConfirm install={install} />
      {models.map((card) => isNotInstalled(card) ? installable(card) : (
        <button key={card.id} type="button" className={`cr-model${card.id === current ? " on" : ""}`} disabled={!!card.unavailable}
          aria-pressed={card.id === current} title={card.unavailable?.detail} onClick={() => onPick(card.id)}>
          <ModelCover model={card} />
          <span className="cr-model-text">
            <b>{modelLabel(card, models)}</b>
            <QuantLine card={card} error={!!card.unavailable} status={card.unavailable && t(unavailableKey(card.unavailable.code))} />
          </span>
          {card.id === current && <Check className="cr-model-check" size={16} aria-hidden="true" />}
        </button>
      ))}
      {install.error && <div role="alert" className="cr-models-err">{install.error}</div>}
    </div>
  );
}
