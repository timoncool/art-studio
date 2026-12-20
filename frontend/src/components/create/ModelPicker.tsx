import RankingSource from "./RankingSource";
import { modelChoiceLabel, modelLabel } from "./modelLabel";
import { useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Check, Cloud, Images, LayoutGrid, List, X } from "lucide-react";
import { named } from "../../lib/a11y";
import { art, type ModelCard } from "../../lib/art";
import { familyCoverMedia } from "../../lib/familyCovers";
import Hint from "../Hint";
import Cover from "../models/Cover";
import "../models/models.css";
import { useCreate } from "./createStore";
import { cardLacks } from "../models/familiesLogic";
import { isNotInstalled, unavailableKey } from "./modelDownload";
import { InstallBar, InstallButton, InstallConfirm } from "./ModelInstall";
import ModelList, { QuantLine } from "./ModelList";
import { examplesOf, MAX_EXAMPLES, useModelPick, type ModelExample, type ModelView } from "./modelPick";
import { useModelInstall } from "./useModelInstall";

const EXAMPLE_WIDTH = 256;
const TILE: CSSProperties & { "--md-tile": string } = { "--md-tile": "132px" };
const VIEWS: { view: ModelView; Icon: typeof List; key: "create.pick.viewGrid" | "create.pick.viewList" }[] = [
  { view: "grid", Icon: LayoutGrid, key: "create.pick.viewGrid" },
  { view: "list", Icon: List, key: "create.pick.viewList" },
];

const reloadModels = () => { void useCreate.getState().load(); };

function Examples({ name, examples, pinned }: { name: string; examples: ModelExample[]; pinned: boolean }) {
  const { t } = useTranslation();
  const pin = useModelPick((s) => s.pin);
  return (
    <section className="cr-pick-examples" aria-label={t("create.pick.examplesOf", { name })}>
      <div className="cr-pick-examples-head">
        <span className="cr-label">{t("create.pick.examplesOf", { name })}</span>
        {pinned && <button type="button" className="cr-icon cr-icon-s" {...named(t("create.pick.hideExamples"))} onClick={() => pin(null)}><X size={15} /></button>}
      </div>
      {examples.length === 0 && <p className="cr-note">{t("create.pick.noExamples")}</p>}
      {examples.map((example) => (
        <figure key={example.task} className="cr-pick-example">
          <img src={art.thumbUrl(example.work, EXAMPLE_WIDTH)} alt="" loading="lazy" draggable={false} />
          <figcaption>
            <p title={example.prompt || undefined}>{example.prompt || t("create.pick.noPrompt")}</p>
          </figcaption>
        </figure>
      ))}
    </section>
  );
}

function ModelGrid({ models, current, onPick, over, onOver }: { models: ModelCard[]; current: string | undefined; onPick: (id: string) => void; over: string | null; onOver: (id: string) => void }) {
  const { t } = useTranslation();
  const tasks = useCreate((s) => s.tasks);
  const pinned = useModelPick((s) => s.pinned);
  const pin = useModelPick((s) => s.pin);
  const install = useModelInstall(reloadModels);
  const shown = models.find((card) => card.id === (pinned ?? over));
  return (
    <>
      <InstallConfirm install={install} />
      <div className="cr-pick-grid" style={TILE}>
        {models.map((card) => {
          const name = modelLabel(card, models);
          const choice = modelChoiceLabel(card, models);
          const view = isNotInstalled(card) ? install.view(card) : null;
          const blocked = !!card.unavailable && view?.resolution?.kind !== "missing";
          const examples = examplesOf(card.id, tasks);
          const on = card.id === current;
          const names = view && !view.running && !view.paused && !view.failed ? cardLacks(card) : null;
          const lacks = names !== null ? t("models.families.lacks", { names }) : null;
          const why = view ? view.line : card.unavailable ? t(unavailableKey(card.unavailable.code)) : null;
          const isError = Boolean(view?.failed || (!view && card.unavailable));
          const tip = view?.cause ?? lacks ?? card.unavailable?.detail;
          return (
            <div key={card.id} role="group" aria-label={name} className={`md-tile cr-pick-tile${card.place === "cloud" ? " cr-cloud-tile" : ""}${on ? " on" : ""}${blocked ? " off" : ""}`}
              onMouseEnter={() => onOver(card.id)} onFocus={() => onOver(card.id)}>
              <button type="button" className="cr-pick-main" disabled={blocked} aria-pressed={on} aria-label={t("create.pick.choose", { name })} aria-description={choice}
                title={blocked ? card.unavailable?.detail : t("create.pick.choose", { name: choice })} onClick={() => onPick(card.id)}>
                <Cover key={card.id} media={familyCoverMedia(card.family, card.id)} blur={0} label={name} />
              </button>
              <span className="md-marks">
                {on && <span className="md-mark good" {...named(t("create.pick.chosen"))}><Check size={14} /></span>}
                {card.place === "cloud" && <span className="md-mark" {...named(t("create.pick.cloud"))}><Cloud size={14} /></span>}
              </span>
              <span className="md-cap">
                <b>{name}</b>
                <QuantLine card={card} status={why} error={isError} tip={tip} />
                {view?.running && <InstallBar pct={view.pct} />}
                <span className="cr-pick-acts">
                  {view && <InstallButton familyId={card.family} install={install} view={view} />}
                  <button type="button" className="cr-chip cr-small" aria-pressed={pinned === card.id} {...named(t("create.pick.examplesOf", { name }))}
                    onClick={() => pin(pinned === card.id ? null : card.id)}>
                    <Images size={14} /><span className="mono">{examples.length}</span>
                  </button>
                </span>
              </span>
            </div>
          );
        })}
      </div>
      {install.error && <div role="alert" className="cr-models-err">{install.error}</div>}
      {shown && <Examples name={modelLabel(shown, models)} examples={examplesOf(shown.id, tasks)} pinned={pinned === shown.id} />}
    </>
  );
}

/** The choice of a model in the Create panel: cards with covers first, the list of names as the other view. */
export default function ModelPicker({ models, current, onPick }: { models: ModelCard[]; current: string | undefined; onPick: (id: string) => void }) {
  const { t } = useTranslation();
  const view = useModelPick((s) => s.view);
  const setView = useModelPick((s) => s.setView);
  const [over, setOver] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const search = models.some(card => card.place === "cloud") || models.length > 8;
  const term = search && query.trim().toLowerCase();
  const visible = term ? models.filter(card => [card.name, card.family, card.engine_name, card.id]
    .some(value => value?.toLowerCase().includes(term))) : models;
  return (
    <div className="cr-model-pick" onMouseLeave={() => setOver(null)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOver(null); }}>
      <div className="cr-pick-head">
        <Hint text={t("create.pick.hint", { max: MAX_EXAMPLES })} />
        <div className="cr-seg" role="group" aria-label={t("create.pick.view")}>
          {VIEWS.map(({ view: one, Icon, key }) => (
            <button key={one} type="button" className={view === one ? "on" : ""} aria-pressed={view === one} {...named(t(key))} onClick={() => setView(one)}><Icon size={15} /></button>
          ))}
        </div>
      </div>
      <RankingSource models={models} />
      {search && <input type="search" className="cr-input" value={query} onChange={event => setQuery(event.currentTarget.value)}
        aria-label={t("create.cloudControls.search")} placeholder={t("create.cloudControls.search")} />}
      {visible.length === 0 && <p className="cr-note">{t("create.pick.noModels")}</p>}
      {view === "list" ? <ModelList models={visible} current={current} onPick={onPick} /> : <ModelGrid models={visible} current={current} onPick={onPick} over={over} onOver={setOver} />}
    </div>
  );
}
