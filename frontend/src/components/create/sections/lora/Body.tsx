import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, RotateCcw, X } from "lucide-react";
import type { Asset, ModelCard } from "../../../../lib/art";
import { fmtBytes } from "../../../../lib/format";
import { useKeymap, withKey } from "../../../../lib/keyStore";
import Cover from "../../../models/Cover";
import { useFamilies } from "../../../models/familiesStore";
import { blurRadius } from "../../../models/modelsLogic";
import { useModels } from "../../../models/modelsStore";
import { useCreate } from "../../createStore";
import { coverOf } from "./cover";
import { shownOf } from "../../taskViews";
import { enabledOf, fitOf, hasWord, recommendedWeight, refusalOf, stops, triggersOf, weightText, withoutWord, withTriggers, type Entry, type Heard } from "./logic";
import { useLora } from "./store";
import CompareButton from "../grid/CompareButton";
import "./lora.css";

const SLIDER_MIN = -2;
const SLIDER_MAX = 2;

function Weight({ entry, asset }: { entry: Entry; asset: Asset | undefined }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const setWeight = useLora((s) => s.setWeight);
  const commit = () => {
    if (draft !== null && draft.trim() !== "" && Number.isFinite(Number(draft))) setWeight(entry.asset, Number(draft));
    setDraft(null);
  };
  const familyWeight = useFamilies((s) => s.overview?.families.find((one) => one.id === entry.family)?.lora_weight);
  const recommended = recommendedWeight(asset, familyWeight);
  const atDefault = entry.weight === recommended;
  return (
    <div className="lr-weight">
      <input type="range" min={SLIDER_MIN} max={SLIDER_MAX} step={0.05} value={Math.min(SLIDER_MAX, Math.max(SLIDER_MIN, entry.weight))}
        aria-label={t("lora.weight")} onChange={(event) => setWeight(entry.asset, Number(event.target.value))} />
      <input type="number" className="cr-input mono lr-number" min={-4} max={4} step={0.05} value={draft === null ? weightText(entry.weight) : draft}
        aria-label={t("lora.weight")} onChange={(event) => setDraft(event.target.value)} onBlur={commit}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commit(); } }} />
      <button type="button" className={`cr-chip lr-reco${atDefault ? " on" : ""}`} aria-pressed={atDefault} title={t("lora.defaultWeightHint")} onClick={() => setWeight(entry.asset, recommended)}>
        <RotateCcw size={12} />{t("lora.defaultWeight", { value: weightText(recommended) })}
      </button>
      <CompareButton what="lora_weight" asset={entry.asset} name={`${t("lora.weight")} · ${entry.name}`} />
    </div>
  );
}

function Triggers({ entry }: { entry: Entry }) {
  const { t } = useTranslation();
  const prompt = useCreate((s) => s.prompt);
  const set = useCreate((s) => s.set);
  if (entry.triggers.length === 0) return <small className="lr-muted">{t("lora.noTriggers")}</small>;
  return (
    <div className="lr-chips" role="group" aria-label={t("lora.triggers")}>
      {entry.triggers.map((word) => {
        const inside = hasWord(prompt, word);
        const title = inside ? t("lora.triggerRemove") : t("lora.triggerInsert");
        return (
          <button key={word} type="button" className={`md-chip lr-trigger${inside ? " in" : entry.enabled ? " pending" : ""}`} aria-pressed={inside} title={title}
            onClick={() => set({ prompt: inside ? withoutWord(prompt, word) : withTriggers(prompt, [word]).prompt })}>
            {word}
          </button>
        );
      })}
    </div>
  );
}

function EntryCard({ entry, model, asset, ready, refusal }: { entry: Entry; model: ModelCard | undefined; asset: Asset | undefined; ready: boolean; refusal: string | null }) {
  const { t } = useTranslation();
  const adult = useModels((s) => s.adult);
  const toggle = useLora((s) => s.toggle);
  const remove = useLora((s) => s.remove);
  const missing = ready && !asset;
  const fit = fitOf(model, entry.family);
  const level = asset && asset.examples.length > 0 ? asset.examples[0].adult_level : 0;
  const badge = missing ? t("lora.badge.missing") : stops(fit) ? t("lora.badge.incompatible") : refusal !== null ? t("lora.badge.noEffect") : fit === "unknown" ? t("lora.badge.unknownBase") : null;
  return (
    <li className={`lr-entry${entry.enabled ? "" : " off"}${stops(fit) || missing || refusal !== null ? " bad" : ""}`}>
      <div className="lr-entry-head">
        <span className="lr-thumb"><Cover media={coverOf(asset)} blur={blurRadius(level, 44, adult)} label="" /></span>
        <span className="lr-entry-name">
          <b>{entry.name}</b>
          <small className="lr-muted">
            {entry.base ? t("lora.for", { base: entry.base }) : t("lora.baseUnknown")}
            {asset && <> · {t("lora.size", { size: fmtBytes(asset.bytes) })}</>}
          </small>
        </span>
        {badge && <span className="lr-badge bad">{badge}</span>}
        {entry.autoOff && !entry.enabled && <span className="lr-badge">{t("lora.badge.autoOff")}</span>}
        <button type="button" role="switch" aria-checked={entry.enabled} className={`cr-tg lr-switch${entry.enabled ? " on" : ""}`}
          title={entry.enabled ? t("lora.switchOff", { name: entry.name }) : t("lora.switchOn", { name: entry.name })}
          aria-label={entry.enabled ? t("lora.switchOff", { name: entry.name }) : t("lora.switchOn", { name: entry.name })} onClick={() => toggle(entry.asset)} />
        <button type="button" className="cr-icon lr-x" title={t("lora.remove", { name: entry.name })} aria-label={t("lora.remove", { name: entry.name })} onClick={() => remove(entry.asset)}><X size={14} /></button>
      </div>
      {refusal !== null && <p className="lr-reason bad" role="alert">{refusal}</p>}
      <Weight entry={entry} asset={asset} />
      <div className="lr-scope">
        <span className="cr-seg" role="group" aria-label={t("lora.scopeLabel")}>
          <button type="button" className="on" aria-pressed="true">{t("lora.scope.whole")}</button>
          <button type="button" disabled title={t("lora.scope.reason")}>{t("lora.scope.blocks")}</button>
          <button type="button" disabled title={t("lora.scope.reason")}>{t("lora.scope.steps")}</button>
        </span>
        <small className="lr-muted">{t("lora.scope.reason")}</small>
      </div>
      <div className="lr-scope">
        <span className="cr-seg" role="group" aria-label={t("lora.scope.splitLabel")}>
          <button type="button" disabled title={t("lora.scope.splitReason")}>{t("lora.scope.textEncoder")}</button>
          <button type="button" disabled title={t("lora.scope.splitReason")}>{t("lora.scope.model")}</button>
        </span>
        <small className="lr-muted">{t("lora.scope.splitReason")}</small>
      </div>
      <Triggers entry={entry} />
    </li>
  );
}

export default function Body({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const entries = useLora((s) => s.entries);
  const assets = useLora((s) => s.assets);
  const phase = useLora((s) => s.phase);
  const error = useLora((s) => s.error);
  const bootError = useLora((s) => s.bootError);
  const open = useLora((s) => s.open);
  useKeymap();
  const prompt = useCreate((s) => s.prompt);
  const plan = useCreate((s) => s.plan);
  const submitError = useCreate((s) => s.submitError);
  const submitRefusal = useCreate((s) => s.submitRefusal);
  const submitModel = useCreate((s) => s.submitRefusalModel);
  const shown = useCreate((s) => shownOf(s).unit);
  const shownModel = useCreate((s) => shownOf(s).task?.model ?? null);
  // a refusal is about the model it was given for: after a switch it says nothing of the LoRA on this one
  const heard: Heard[] = [
    ...(plan.state === "refused" ? [{ refusal: plan.refusal, text: plan.text }] : []),
    ...(model && submitModel === model.id ? [{ refusal: submitRefusal, text: submitError }] : []),
    ...(shown && model && shownModel === model.id ? [{ refusal: shown.refusal, text: shown.error }] : []),
  ];
  const cannot = !!model && !model.caps.lora;
  const modelName = model ? model.name : "";
  const on = enabledOf(entries);
  const launched = withTriggers(prompt, triggersOf(entries));
  return (
    <div className="lr-body">
      {bootError !== null && (
        <div className="lr-state bad" role="alert">
          <p>{t("lora.problem.host", { detail: bootError })}</p>
          <button type="button" className="cr-chip" onClick={() => useLora.getState().boot()}>{t("lora.fix.retry")}</button>
        </div>
      )}
      {phase === "error" && (
        <div className="lr-state bad" role="alert">
          <p>{t("lora.picker.error", { error: error ? error : "" })}</p>
          <button type="button" className="cr-chip" onClick={() => void useLora.getState().load()}>{t("lora.picker.retry")}</button>
        </div>
      )}
      {cannot && <p className="lr-reason bad">{t("lora.reason.unsupported", { model: modelName })}</p>}
      {entries.length === 0 ? (
        <p className="lr-muted lr-empty">{t("lora.empty")}</p>
      ) : (
        <ul className="lr-stack">
          {entries.map((entry) => <EntryCard key={entry.asset} entry={entry} model={model} asset={assets.find((one) => one.id === entry.asset)} ready={phase === "ready"} refusal={entry.enabled ? refusalOf(entry.asset, heard) : null} />)}
        </ul>
      )}
      <button type="button" className="cr-chip lr-add" disabled={cannot} title={cannot ? t("lora.reason.unsupported", { model: modelName }) : withKey(t("lora.add"), "prompt-lora")} onClick={() => open(false)}>
        <Plus size={16} />{t("lora.add")}
      </button>
      {launched.added.length > 0 && <small className="lr-muted lr-length">{t("lora.willAdd", { words: launched.added.join(", ") })}</small>}
      {on.length > 0 && <small className="lr-muted lr-length">{t("lora.length", { chars: launched.prompt.length })}</small>}
    </div>
  );
}
