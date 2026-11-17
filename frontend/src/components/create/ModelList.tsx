import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../lib/art";
import { cardLacks } from "../models/familiesLogic";
import { useFamilies } from "../models/familiesStore";
import { useCreate } from "./createStore";
import { isNotInstalled, unavailableKey } from "./modelDownload";
import { InstallBar, InstallButton, InstallConfirm } from "./ModelInstall";
import { useModelInstall } from "./useModelInstall";

const reloadModels = () => { void useCreate.getState().load(); };

export default function ModelList({ models, current, onPick }: { models: ModelCard[]; current: string | undefined; onPick: (id: string) => void }) {
  const { t } = useTranslation();
  const install = useModelInstall(reloadModels);
  const overview = useFamilies((s) => s.overview);

  const installable = (card: ModelCard) => {
    const view = install.view(card);
    const names = !view.running && !view.paused && !view.failed ? cardLacks(overview, card) : [];
    const lacks = names.length > 0 ? t("models.families.lacks", { names: names.join(", ") }) : null;
    return (
      <div key={card.id} className="cr-model dl">
        <span className="cr-model-mark" />
        <span className="cr-model-text">
          <b>{card.name}</b>
          <small className={lacks || view.failed ? "bad" : ""} title={view.cause}>{lacks ?? view.line}</small>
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
          <span className="cr-model-mark" />
          <span className="cr-model-text">
            <b>{card.name}</b>
            <small className={card.unavailable ? "bad" : ""}>{card.unavailable ? t(unavailableKey(card.unavailable.code)) : card.engine_name}</small>
          </span>
        </button>
      ))}
      {install.error && <div role="alert" className="cr-models-err">{install.error}</div>}
    </div>
  );
}
