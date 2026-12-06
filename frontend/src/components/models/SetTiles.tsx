import { useTranslation } from "react-i18next";
import { Check, Sparkles } from "lucide-react";
import { named } from "../../lib/a11y";
import { art, type ModelCard } from "../../lib/art";
import type { Media } from "../../lib/catalog";
import { familyCoverMedia } from "../../lib/familyCovers";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { isNotInstalled, unavailableKey } from "../create/modelDownload";
import { InstallBar, InstallButton } from "../create/ModelInstall";
import { askPromptFocus } from "../create/promptFocus";
import type { ModelInstall } from "../create/useModelInstall";
import Cover from "./Cover";
import { coverWork, type Family } from "./modelsLogic";
import { StatusIcon } from "./StatusLine";

const COVER_WIDTH = 512;
const workCover = (work: string): Media => ({ url: art.thumbUrl(work, COVER_WIDTH), width: null, height: null, kind: "image", preview_url: null, adult_level: 0 });

/** The program's own sets as tiles: the newest work made with a set is its cover; a set that is not installed downloads from its tile. */
export default function SetTiles({ sets, families, install }: { sets: ModelCard[]; families: Family[]; install: ModelInstall }) {
  const { t } = useTranslation();
  const tasks = useCreate((s) => s.tasks);
  const setSection = useStore((s) => s.setSection);
  const toCreate = (card: ModelCard) => {
    useCreate.getState().set({ modelId: card.id });
    askPromptFocus();
    setSection("create");
  };
  return sets.map((card) => {
    const view = isNotInstalled(card) ? install.view(card) : null;
    const usable = !card.unavailable;
    const work = coverWork(card.id, tasks);
    const family = families.find((one) => one.id === card.family)?.name ?? card.name;
    const primary = () => {
      if (usable) toCreate(card);
      else if (view && !view.running && !install.downloading && view.need.ids.length > 0) install.ask(view.need.ids);
    };
    return (
      <div key={card.id} data-tile={`set:${card.id}`} tabIndex={0} role="group" aria-label={card.name} className={`md-tile md-set${usable ? " installed" : ""}`}
        onKeyDown={(event) => { if (event.key === "Enter" && event.target === event.currentTarget) { event.preventDefault(); primary(); } }}>
        <Cover key={work ?? card.family} media={work ? workCover(work) : familyCoverMedia(card.family, card.id)} blur={0} label={family} />
        {usable && <span className="md-marks"><span className="md-mark good" {...named(t("setup.installed"))}><Check size={14} /></span></span>}
        <span className="md-cap">
          <b>{card.name}</b>
          <small>{card.engine_name}</small>
          {view && <small className="md-status-text">{view.failed && <StatusIcon tone="bad" />}{view.line}</small>}
          {!view && card.unavailable && <small className="md-status-text"><StatusIcon tone="bad" />{t(unavailableKey(card.unavailable.code))}</small>}
          {view?.cause && <span className="md-quiet md-set-cause" title={view.cause}>{view.cause}</span>}
          {!view && card.unavailable?.detail && <span className="md-quiet md-set-cause" title={card.unavailable.detail}>{card.unavailable.detail}</span>}
          {view?.running && <InstallBar pct={view.pct} />}
          <span className="md-set-acts">
            {view && <InstallButton install={install} view={view} />}
            {usable && <button type="button" className="cr-chip" onClick={() => toCreate(card)}><Sparkles size={14} />{t("models.toCreate")}</button>}
          </span>
        </span>
      </div>
    );
  });
}
