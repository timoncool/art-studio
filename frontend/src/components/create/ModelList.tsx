import { engineLabel, modelLabel } from "./modelLabel";
import { familyCoverUrl } from "../../lib/familyCovers";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../lib/art";
import { cardLacks } from "../models/familiesLogic";
import { useCreate } from "./createStore";
import { isNotInstalled, unavailableKey } from "./modelDownload";
import { InstallBar, InstallButton, InstallConfirm } from "./ModelInstall";
import { useModelInstall } from "./useModelInstall";

export function ModelCover({ model }: { model: ModelCard | undefined }) {
  const url = familyCoverUrl(model?.family, model?.id);
  return url ? <img className="cr-cover" src={url} alt="" /> : <span className="cr-model-mark" />;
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
            aria-pressed={on} aria-label={t("create.pick.choose", { name: modelLabel(card, models) })} onClick={() => onPick(card.id)}>
            <ModelCover model={card} />
            <span className="cr-model-text">
              <b>{modelLabel(card, models)}</b>
              <small className={view.failed ? "bad" : ""} title={view.cause ?? lacks ?? undefined}>{view.line}</small>
            </span>
          </button>
          {view.running && <InstallBar pct={view.pct} />}
        </span>
        <InstallButton install={install} view={view} />
      </div>
    );
  };

  return (
    <div className="cr-models">
      <InstallConfirm install={install} />
      {models.map((card) => isNotInstalled(card) ? installable(card) : (
        <button key={card.id} type="button" className={`cr-model${card.id === current ? " on" : ""}`} disabled={!!card.unavailable}
          title={card.unavailable?.detail} onClick={() => onPick(card.id)}>
          <ModelCover model={card} />
          <span className="cr-model-text">
            <b>{card.unavailable ? modelLabel(card, models) : card.name}</b>
            <small className={card.unavailable ? "bad" : ""}>{card.unavailable ? t(unavailableKey(card.unavailable.code)) : engineLabel(card, models)}</small>
          </span>
        </button>
      ))}
      {install.error && <div role="alert" className="cr-models-err">{install.error}</div>}
    </div>
  );
}
