import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Dices, Lock, Scaling } from "lucide-react";
import { art, type ModelCard, type ParamSpec } from "../../../lib/art";
import Hint from "../../Hint";
import { useCreate } from "../createStore";
import CompareButton from "../sections/grid/CompareButton";
import { shownOf } from "../taskViews";
import { chooseQuality, chooseSeedMode, followAllDefault, lockShownSeed, makeAllDefault, resetSettings, setLoop, takeSeed } from "./actions";
import { ChoiceField, FieldDot, RangeField } from "./Fields";
import { useField, useSettings, useSize } from "./hooks";
import { useKept } from "./kept";
import { fitting, SAMPLERS, SCHEDULERS } from "./sampling";
import { MAX_SEED, modeOf, nextSeeds, RECENT_SEEDS, recentSeeds, SEED_MODES, seedTyped } from "./seed";
import { changedFields, fieldsOf, GUIDANCE_MARKS, guidanceWord, isTuned, QUALITIES, qualityBase, qualityNow, qualityOf, qualitySteps, typedNumber, valueOf, type FieldId } from "./settings";
import { megapixels, sizeAt } from "./size";

/** A row of the panel that opens its body in place: the name, the dot of a change, the summary. */
function Row({ name, summary, changed, children }: { name: string; summary: string; changed: boolean; children: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="cr-layer" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="cr-l">
          <span className="cr-tg-room" />
          {name}
          {changed && <span className="cr-dot" role="img" aria-label={t("create.changed")} />}
        </span>
        <span className="cr-lv">{summary}</span>
      </button>
      {open && <div className="cr-section cr-fields">{children}</div>}
    </>
  );
}

const SETTING_FIELDS: FieldId[] = ["steps", "guidance", "sampler", "scheduler"];

/** Quality: the three presets with their numbers, then steps, prompt adherence, sampler and schedule. */
export function QualityRow({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const settings = useSettings();
  const budget = useCreate((s) => s.budget);
  const aspect = useCreate((s) => s.aspect);
  const exact = useCreate((s) => s.exactSize !== null);
  const kept = useKept((s) => (model ? s.defaults[model.id] : undefined));
  const size = useSize(model);
  if (!model) return <Row name={t("create.layer.quality")} summary={t("create.noModel")} changed={false}><p className="cr-note">{t("create.form.qualityNoModel")}</p></Row>;
  const fields = fieldsOf(model);
  const changed = changedFields(settings, model, kept);
  const steps = valueOf(settings, model, kept, "steps") as number;
  const guidance = valueOf(settings, model, kept, "guidance");
  const now = qualityNow(model, kept, settings.steps, budget, exact);
  const stepsText = t("create.stepsN", { count: steps });
  const numbers = (quality: (typeof QUALITIES)[number]) => {
    const at = sizeAt(model, aspect, qualityOf(model, kept, quality).budget);
    return t("create.form.qualityNumbers", { steps: qualitySteps(model, kept, quality), width: at.width, height: at.height, mp: megapixels(at) });
  };
  const tuned = isTuned(kept);
  const ownSize = !!size && size.width === model.defaults.width && size.height === model.defaults.height;
  const nothing = t("create.form.nothingChanged");
  return (
    <Row name={t("create.layer.quality")} summary={now ? `${t(`create.form.quality.${now}`)} · ${stepsText}` : stepsText} changed={changed.some((field) => SETTING_FIELDS.includes(field))}>
      <div>
        <div className="cr-label">{t("create.layer.quality")} <Hint text={t("create.form.hint.quality", { steps: qualityBase(model, kept) })} /></div>
        <div className="cr-seg cr-wide-seg">
          {QUALITIES.map((quality) => (
            <button key={quality} type="button" className={now === quality ? "on" : ""} aria-pressed={now === quality} title={numbers(quality)} onClick={() => chooseQuality(quality)}>{t(`create.form.quality.${quality}`)}</button>
          ))}
        </div>
        <div className="cr-note mono">{numbers(now ?? "balanced")}</div>
      </div>
      <RangeField model={model} field="steps" label={t("create.steps")} hint={t("create.form.hint.steps", { value: model.defaults.steps })} min={1} max={Math.max(50, model.defaults.steps * 3)} step={1} />
      {fields.includes("guidance") && (
        <RangeField
          model={model} field="guidance" min={1} max={20} step={0.5} hint={t("create.form.hint.guidance", { value: model.defaults.guidance ?? "" })}
          label={typeof guidance === "number" ? t("create.form.guidanceIs", { word: t(`create.form.guidanceWord.${guidanceWord(guidance)}`) }) : t("create.form.guidance")}
          marks={GUIDANCE_MARKS.map((mark) => ({ value: mark.value, label: t(`create.form.guidanceWord.${mark.word}`) }))}
        />
      )}
      {fields.includes("sampler") && (
        <div className="cr-pair">
          <ChoiceField model={model} field="sampler" label={t("create.form.sampler")} hint={t("create.form.hint.sampler", { name: model.defaults.sampler ?? "" })} names={fitting(SAMPLERS, model.prediction, [model.defaults.sampler, settings.sampler])} />
          <ChoiceField model={model} field="scheduler" label={t("create.form.scheduler")} hint={t("create.form.hint.scheduler")} own={t("create.form.engineOwn")} names={fitting(SCHEDULERS, model.prediction, [model.defaults.scheduler, settings.scheduler])} />
        </div>
      )}
      <div className="cr-resets">
        <button type="button" className="cr-chip cr-small" disabled={changed.length === 0 && ownSize} title={changed.length === 0 && ownSize ? nothing : undefined} onClick={resetSettings}>{t("create.form.resetAll")}</button>
        <button type="button" className="cr-chip cr-small" disabled={changed.length === 0} title={changed.length === 0 ? nothing : undefined} onClick={makeAllDefault}>{t("create.form.makeAllDefault")}</button>
        {tuned && <button type="button" className="cr-chip cr-small" onClick={followAllDefault}>{t("create.form.followAllDefault")}</button>}
      </div>
    </Row>
  );
}

/** Seed: the four modes, the seed itself, the seeds of the next batch and the seeds of recent pictures. */
export function SeedRow({ onResize }: { onResize: () => void }) {
  const { t } = useTranslation();
  const seed = useCreate((s) => s.seed);
  const kept = useCreate((s) => s.seedMode);
  const count = useCreate((s) => s.count);
  const tasks = useCreate((s) => s.tasks);
  const shown = useCreate((s) => shownOf(s).unit);
  const setForm = useCreate((s) => s.setForm);
  const mode = modeOf(kept, seed);
  const next = nextSeeds(kept, seed, count);
  const recent = recentSeeds(tasks);
  const summary = mode === "random" ? t("create.form.seedMode.random") : `${t(`create.form.seedMode.${mode}`)} · ${seed}`;
  // the refusal is said while the seed is still the one it left in place
  const [refusal, setRefused] = useState<{ text: string; kept: string } | null>(null);
  const refused = refusal && refusal.kept === seed ? refusal.text : null;
  const typed = (text: string) => {
    const got = seedTyped(text);
    if ("refused" in got) return setRefused({ text: got.refused, kept: seed });
    setRefused(null);
    setForm(got.seed === "" ? { seed: "", seedMode: "random" } : { seed: got.seed, seedMode: mode === "random" ? "locked" : mode });
  };
  return (
    <Row name={t("create.seed")} summary={summary} changed={mode !== "random"}>
      <div>
        <div className="cr-label gr-label">{t("create.seed")} <Hint text={t("create.form.hint.seed")} /><CompareButton field="seed" values={[seed]} name={t("create.seed")} /></div>
        <div className="cr-seg cr-wide-seg">
          {SEED_MODES.map((one) => (
            <button key={one} type="button" className={mode === one ? "on" : ""} aria-pressed={mode === one} aria-label={t(`create.form.seedMode.${one}`)} title={t(`create.form.seedHint.${one}`)} onClick={() => chooseSeedMode(one)}>
              {one === "random" && <Dices size={14} />}{one === "locked" && <Lock size={14} />}{one === "up" ? "+1" : one === "down" ? "−1" : t(`create.form.seedMode.${one}`)}
            </button>
          ))}
        </div>
      </div>
      <input className="cr-input mono" inputMode="numeric" value={seed} placeholder={t("create.seedNew")} aria-label={t("create.seed")} onChange={(event) => typed(event.target.value)} />
      {refused && <div className="cr-note warn" role="alert">{t("create.form.seedTooLarge", { seed: refused, max: MAX_SEED })}</div>}
      <div className="cr-note mono">{next ? t("create.form.seedNext", { seeds: next.slice(0, 4).join(", ") + (next.length > 4 ? " …" : "") }) : t("create.form.seedNextNew")}</div>
      {recent.length > 0 && (
        <div>
          <div className="cr-label">{t("create.form.seedRecent")} <Hint text={t("create.form.hint.seedRecent", { max: RECENT_SEEDS })} /></div>
          <div className="cr-seeds">
            {recent.map((one) => (
              <button key={one.seed} type="button" className={String(one.seed) === seed ? "on" : ""} title={t("create.form.seedUse", { seed: one.seed })} aria-label={t("create.form.seedUse", { seed: one.seed })} onClick={() => takeSeed(one.seed)}>
                <img src={art.thumbUrl(one.work, 96)} alt="" />
                <span className="mono">{one.seed}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <button type="button" className="cr-chip cr-small" disabled={!shown?.work} title={t("create.form.seedOtherSizeHint")} onClick={() => { if (lockShownSeed()) onResize(); }}><Scaling size={14} />{t("create.form.seedOtherSize")}</button>
    </Row>
  );
}

function Switch({ model, param }: { model: ModelCard; param: ParamSpec }) {
  const field = `raw.${param.key}` as FieldId;
  const { value, put } = useField(model, field);
  return (
    <div className="cr-field">
      <div className="cr-field-head">
        <button type="button" role="switch" aria-checked={value === true} aria-label={param.key} className="cr-switch" onClick={() => put(value !== true)}><span className={`cr-tg${value === true ? " on" : ""}`} /></button>
        <span className="cr-label mono">{param.key}</span>
        <FieldDot model={model} field={field} />
      </div>
    </div>
  );
}

function Typed({ model, param }: { model: ModelCard; param: ParamSpec }) {
  const { t } = useTranslation();
  const field = `raw.${param.key}` as FieldId;
  const { value, put } = useField(model, field);
  const [draft, setDraft] = useState<string | null>(null);
  const numeric = param.kind !== "text";
  const step = param.kind === "int" ? 1 : param.step;
  const refused = numeric && draft !== null && typedNumber(draft, param.min, param.max, step) === "outside" ? draft.trim() : null;
  const typed = (text: string) => {
    if (!numeric) return put(text);
    setDraft(text);
    const number = typedNumber(text, param.min, param.max, step);
    if (typeof number === "number") put(number);
  };
  return (
    <div className="cr-field">
      <div className="cr-field-head"><span className="cr-label mono">{param.key}</span><FieldDot model={model} field={field} /></div>
      <input className="cr-input mono" type={numeric ? "number" : "text"} min={param.min ?? undefined} max={param.max ?? undefined} step={param.step ?? undefined} value={draft ?? (value == null ? "" : String(value))} aria-label={param.key} aria-invalid={refused !== null}
        onChange={(event) => typed(event.target.value)} onBlur={() => setDraft(null)} />
      {refused !== null && (
        <div className="cr-note warn" role="alert">
          {param.min != null && param.max != null ? t("create.form.numberOutside", { value: refused, min: param.min, max: param.max }) : t("create.form.numberBad", { value: refused })}
        </div>
      )}
    </div>
  );
}

/** One setting the family describes: the control follows the kind of the setting. */
function Param({ model, param }: { model: ModelCard; param: ParamSpec }) {
  const field = `raw.${param.key}` as FieldId;
  if (param.kind === "bool") return <Switch model={model} param={param} />;
  if (param.kind === "choice") return <ChoiceField model={model} field={field} label={param.key} names={param.choices} />;
  if (param.kind !== "text" && param.min != null && param.max != null) {
    return <RangeField model={model} field={field} label={param.key} min={param.min} max={param.max} step={param.step ?? (param.kind === "int" ? 1 : 0.1)} />;
  }
  return <Typed model={model} param={param} />;
}

/** Advanced: the settings the model's family describes as data; a family that describes none has no such row. */
export function AdvancedRow({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const settings = useSettings();
  const kept = useKept((s) => (model ? s.defaults[model.id] : undefined));
  if (!model || model.params.length === 0) return null;
  const changed = changedFields(settings, model, kept).filter((field) => field.startsWith("raw.")).length;
  return (
    <Row name={t("create.form.advanced")} summary={changed > 0 ? t("create.form.changedN", { n: changed }) : t("create.form.asModel")} changed={changed > 0}>
      <div className="cr-label">{t("create.form.advanced")} <Hint text={t("create.form.hint.advanced")} /></div>
      {model.params.map((param) => <Param key={param.key} model={model} param={param} />)}
    </Row>
  );
}

/** "Until I stop": while on, the next task starts from the panel as it stands each time the last one ends. */
export function LoopRow() {
  const { t } = useTranslation();
  const loop = useCreate((s) => s.loop);
  const mode = useCreate((s) => s.mode);
  return (
    <div className="cr-loop">
      <button type="button" className="cr-layer" role="switch" aria-checked={loop} disabled={!!mode && !loop} title={mode && !loop ? t("create.form.loopNotInMode") : undefined} onClick={() => setLoop(!loop)}>
        <span className="cr-l"><span className={`cr-tg${loop ? " on" : ""}`} aria-hidden="true" />{t("create.form.loop")}</span>
        <span className="cr-lv">{loop ? t("create.form.loopStop") : t("create.off")}</span>
      </button>
      <Hint text={t("create.form.loopHint")} />
    </div>
  );
}
