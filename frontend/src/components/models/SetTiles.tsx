import { useTranslation } from "react-i18next";
import { Check, Sparkles } from "lucide-react";
import { named } from "../../lib/a11y";
import type { ModelCard } from "../../lib/art";
import { familyCoverMedia } from "../../lib/familyCovers";
import { useStore } from "../../store";
import { engineLabel, modelLabel } from "../create/modelLabel";
import { useCreate } from "../create/createStore";
import { isNotInstalled, unavailableKey } from "../create/modelDownload";
import { InstallBar, InstallButton } from "../create/ModelInstall";
import { startBaseDownload } from "../create/startBaseDownload";
import { askPromptFocus } from "../create/promptFocus";
import type { ModelInstall } from "../create/useModelInstall";
import Cover from "./Cover";
import type { Family } from "./modelsLogic";
import { StatusIcon } from "./StatusLine";


export default function SetTiles({ sets, families, install }: { sets: ModelCard[]; families: Family[]; install: ModelInstall }) {
  const { t } = useTranslation();
  const setSection = useStore((s) => s.setSection);
  const toCreate = (card: ModelCard) => {
    useCreate.getState().set({ modelId: card.id });
    askPromptFocus();
    setSection("create");
  };
  return sets.map((card) => {
    const view = isNotInstalled(card) ? install.view(card) : null;
    const usable = !card.unavailable;
    const family = families.find((one) => one.id === card.family)?.name ?? card.name;
    const primary = () => {
      if (usable) toCreate(card);
      else if (view) startBaseDownload(install, view, card.family);
    };
    return (
      <div key={card.id} data-tile={`set:${card.id}`} tabIndex={0} role="group" aria-label={modelLabel(card, sets)} className={`md-tile md-set${usable ? " installed" : ""}`}
        onKeyDown={(event) => { if (event.key === "Enter" && event.target === event.currentTarget) { event.preventDefault(); primary(); } }}>
        <Cover key={card.id} media={familyCoverMedia(card.family, card.id)} blur={0} label={family} />
        {usable && <span className="md-marks"><span className="md-mark good" {...named(t("setup.installed"))}><Check size={14} /></span></span>}
        <span className="md-cap">
          <b>{card.name}</b>
          <small>{engineLabel(card, sets)}</small>
          {view && <small className="md-status-text">{view.failed && <StatusIcon tone="bad" />}{view.line}</small>}
          {!view && card.unavailable && <small className="md-status-text"><StatusIcon tone="bad" />{t(unavailableKey(card.unavailable.code))}</small>}
          {view?.cause && <span className="md-quiet md-set-cause" title={view.cause}>{view.cause}</span>}
          {!view && card.unavailable?.detail && <span className="md-quiet md-set-cause" title={card.unavailable.detail}>{card.unavailable.detail}</span>}
          {view?.running && <InstallBar pct={view.pct} />}
          <span className="md-set-acts">
            {view && <InstallButton familyId={card.family} install={install} view={view} />}
            {usable && <button type="button" className="cr-chip" onClick={() => toCreate(card)}><Sparkles size={14} />{t("models.toCreate")}</button>}
          </span>
        </span>
      </div>
    );
  });
}
