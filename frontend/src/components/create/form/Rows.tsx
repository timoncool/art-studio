import PromptVoice from "../../voice/PromptVoice";
import { choiceName, isPromptParam, paramName } from "./paramNames";
import { useBatch } from "./useBatch";
import { useState, type ReactNode } from "react";
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import { ChevronRight, Dices, Lock, Minus, Plus, Scaling, X } from "lucide-react";
import { art, type ModelCard, type ParamSpec } from "../../../lib/art";
import Hint from "../../Hint";
import { MAX_LOOPBACK_COUNT, useCreate } from "../createStore";
import CompareButton from "../sections/grid/CompareButton";
import { useSections } from "../sections";
import { useLora } from "../sections/lora/store";
import { matchesProfile } from "../sections/lora/speed";
import { compare } from "../sections/grid/entry";
import { openFieldMenu } from "../sections/grid/fieldMenuStore";
import { isColor, isMultiSelect, isRect, isStructured, isSwatch, RECT_KEYS, rectFits, type Swatch } from "../sections/grid/logic";
import { whole, type Rect } from "../sections/references/logic";
import { shownOf } from "../taskViews";
import { chooseQuality, chooseSeedMode, followAllDefault, followDefault, lockShownSeed, makeAllDefault, resetSettings, setLoop, takeSeed } from "./actions";
import { ChoiceField, FieldDot, RangeField } from "./Fields";
import { useField, useSettings, useSize } from "./hooks";
import { useKept } from "./kept";
import { fitting, SAMPLERS, SCHEDULERS } from "./sampling";
import { MAX_SEED, modeOf, nextSeeds, RECENT_SEEDS, recentSeeds, SEED_MODES, seedTyped } from "./seed";
import { changedFields, fieldsOf, GUIDANCE_MARKS, isTuned, paramAvailability, QUALITIES, qualityNow, qualityOf, qualitySteps, typedNumber, valueOf, type FieldId } from "./settings";
import { megapixels, sizeAt } from "./size";

/** A row of the panel that opens its body in place: the name, the dot of a change, the summary. */
function Row({ name, summary, collapsedSummary, changed, children }: { name: string; summary: string; collapsedSummary?: string; changed: boolean; children: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="cr-layer" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="cr-l">
          <ChevronRight size={16} aria-hidden="true" />
          {name}
          {changed && <span className="cr-dot" role="img" aria-label={t("create.changed")} />}
        </span>
        <span className="cr-lv">{open ? summary : collapsedSummary ?? summary}</span>
      </button>
      {open && <div className="cr-section cr-fields">{children}</div>}
    </>
  );
}

const SETTING_FIELDS: FieldId[] = ["steps", "guidance", "sampler", "scheduler"];
const GUIDANCE_RANGE = { min: 1, max: 20 };

/** Quality: the three presets with their numbers, then steps, prompt adherence, sampler and schedule. */
export function QualityRow({ model }: { model: ModelCard | undefined }) {
  const { t, i18n } = useTranslation();
  const settings = useSettings();
  const budget = useCreate((s) => s.budget);
  const aspect = useCreate((s) => s.aspect);
  const exact = useCreate((s) => s.exactSize !== null);
  const kept = useKept((s) => (model ? s.defaults[model.id] : undefined));
  const size = useSize(model);
  const speed = useLora((s) => s.speed);
  const enabled = useSections((s) => s.switches.lora?.enabled !== false);
  if (enabled && speed && matchesProfile(model, speed)) return (
    <div className="cr-quality">
      <div className="cr-note">{t("lora.speed.summary", { steps: t("create.stepsN", { count: speed.profile.steps }) })}</div>
      <button type="button" className="cr-chip" onClick={() => useLora.setState({ speed: null })}>{t("lora.speed.normal")}</button>
    </div>
  );
  if (!model) return <Row name={t("create.layer.quality")} summary={t("create.noModel")} changed={false}><p className="cr-note">{t("create.form.qualityNoModel")}</p></Row>;
  const fields = fieldsOf(model);
  const changed = changedFields(settings, model, kept);
  const steps = valueOf(settings, model, kept, "steps") as number;
  const now = qualityNow(model, kept, settings.steps, budget, exact);
  const stepsText = t("create.stepsN", { count: steps });
  const numbers = (quality: (typeof QUALITIES)[number]) => {
    const at = sizeAt(model, aspect, qualityOf(model, kept, quality).budget);
    return t("create.form.qualityNumbers", { steps: qualitySteps(model, kept, quality), width: at.width, height: at.height, mp: megapixels(at) });
  };
  const tuned = isTuned(kept);
  const ownSize = !!size && size.width === model.defaults.width && size.height === model.defaults.height;
  const nothing = t("create.form.nothingChanged");
  const number = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumSignificantDigits: 21 });
  const guidanceHint = model.defaults.guidance == null ? undefined : [
    t("create.form.hint.guidance", { value: number.format(model.defaults.guidance) }),
    t("create.form.help.range", { min: number.format(GUIDANCE_RANGE.min), max: number.format(GUIDANCE_RANGE.max) }),
  ].join(" ");
  return (
    <div className="cr-quality">
      <div className="cr-quality-presets" role="group" aria-label={t("create.layer.quality")}>
        {QUALITIES.map((quality) => (
          <button key={quality} type="button" aria-pressed={now === quality}
            title={numbers(quality)} onClick={() => chooseQuality(quality)}>
            {t(`create.form.quality.${quality}`)}
          </button>
        ))}
      </div>
      <Row name={t("create.layer.quality")} summary={stepsText} changed={changed.some((field) => SETTING_FIELDS.includes(field))}>
        <RangeField key={model.id + ":steps"} model={model} field="steps" label={t("create.steps")} hint={t("create.form.hint.steps", { value: model.defaults.steps })} min={1} max={Math.max(50, model.defaults.steps * 3)} step={1} />
        {fields.includes("guidance") && (
          <RangeField
            key={model.id + ":guidance"} model={model} field="guidance" {...GUIDANCE_RANGE} step={0.5} hint={guidanceHint}
            label={t("create.form.guidance")}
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
    </div>
  );
}

/** Seed: the four modes, the seed itself, the seeds of the next batch and the seeds of recent pictures. */
export function SeedRow({ onResize }: { onResize?: () => void }) {
  const { t } = useTranslation();
  const seed = useCreate((s) => s.seed);
  const kept = useCreate((s) => s.seedMode);
  const { total: count } = useBatch();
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
              {one === "random" && <Dices size={14} />}{one === "locked" && <Lock size={14} />}{one === "up" ? "+1" : t(`create.form.seedMode.${one}`)}
            </button>
          ))}
        </div>
      </div>
      <input className="cr-input mono" inputMode="numeric" value={seed} placeholder={t("create.seedNew")} aria-label={t("create.seed")} onChange={(event) => typed(event.target.value)} />
      {refused && <div className="cr-note warn" role="alert">{t("create.form.seedTooLarge", { seed: refused, max: MAX_SEED })}</div>}
      <div className="cr-note mono whitespace-normal wrap-anywhere">
        {next ? t("create.form.seedNext", { seeds: next.join(", ") }) : t("create.form.seedNextNew")}
      </div>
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
      {onResize && <button type="button" className="cr-chip cr-small" disabled={!shown?.work} title={t("create.form.seedOtherSizeHint")} onClick={() => { if (lockShownSeed()) onResize(); }}><Scaling size={14} />{t("create.form.seedOtherSize")}</button>}
    </Row>
  );
}

type RawControl = { model: ModelCard; param: ParamSpec; label: string; comparison: ReactNode };

function Switch({ model, param, label, comparison }: RawControl) {
  const field = `raw.${param.key}` as FieldId;
  const { value, put } = useField(model, field);
  return (
    <div className="cr-field">
      <div className="cr-field-head">
        <button type="button" role="switch" aria-checked={value === true} aria-label={label} className="cr-switch" onClick={() => put(value !== true)}><span className={`cr-tg${value === true ? " on" : ""}`} /></button>
        <span className="cr-label mono">{label}</span>
        <FieldDot model={model} field={field} />
        {comparison}
      </div>
    </div>
  );
}

function Typed({ model, param, label, comparison }: RawControl) {
  const { t } = useTranslation();
  const field = `raw.${param.key}` as FieldId;
  const { value, put } = useField(model, field);
  const [draft, setDraft] = useState<string | null>(null);
  const numeric = param.kind !== "text";
  const fieldKey = useCreate(s => [model.id, field, s.activeTask, s.activeUnit].join(":"));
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
      <div className="cr-field-head">
        <span className="cr-label mono">{label}</span><FieldDot model={model} field={field} />{comparison}
        {isPromptParam(param) && <PromptVoice label={label} fieldKey={fieldKey}
          value={value == null ? "" : String(value)} onChange={typed} />}
      </div>
      <input className="cr-input mono" type={numeric ? "number" : "text"} min={param.min ?? undefined} max={param.max ?? undefined} step={param.step ?? undefined} value={draft ?? (value == null ? "" : String(value))} aria-label={label} aria-invalid={refused !== null}
        onChange={(event) => typed(event.target.value)} onBlur={() => setDraft(null)} />
      {refused !== null && (
        <div className="cr-note warn" role="alert">
          {param.min != null && param.max != null ? t("create.form.numberOutside", { value: refused, min: param.min, max: param.max }) : t("create.form.numberBad", { value: refused })}
        </div>
      )}
    </div>
  );
}

const RECT_LABELS = { x: "create.side.left", y: "create.side.top", w: "prompts.style.param_width", h: "prompts.style.param_height" } as const;
function RectFields({ value, put }: { value: Rect; put: (rect: Rect) => void }) {
  const { t } = useTranslation();
  const outside = !rectFits(value);
  return (
    <div className="cr-pair">
      {RECT_KEYS.map((key) => (
        <label key={key} className="cr-label">
          {t(RECT_LABELS[key])}
          <input type="number" className="cr-input mono" min={0} max={1} step="any" aria-invalid={outside} value={value[key]}
            onChange={(event) => {
              const number = typedNumber(event.target.value, 0, 1, null);
              if (typeof number === "number") put({ ...value, [key]: number });
            }} />
        </label>
      ))}
    </div>
  );
}

function Structured({ model, param, label, comparison }: RawControl) {
  const { t } = useTranslation();
  const field: FieldId = `raw.${param.key}`;
  const { value, put, changed, own } = useField(model, field);
  const add = (run: () => void) => (
    <button type="button" className="cr-chip cr-small" onClick={run}><Plus size={14} />{t("lora.picker.add")}</button>
  );
  const remove = (run: () => void) => (
    <button type="button" className="cr-icon" aria-label={t("lora.fix.remove")} onClick={run}><X size={14} /></button>
  );
  let control: ReactNode;
  const invalid = (
    <>
      <p className="cr-note warn" role="alert">{t("create.launch.problem.refused", { text: label })}</p>
      {(changed || own) && <button type="button" className="cr-chip cr-small" onClick={() => changed ? put(undefined) : followDefault(field)}>{t("create.form.reset")}</button>}
    </>
  );
  switch (param.kind) {
    case "multi_select": {
      if (value != null && !isMultiSelect(value, param.choices)) {
        control = invalid;
        break;
      }
      control = (
        <select multiple className="cr-input mono" aria-label={label} value={value == null ? [] : value}
          onChange={(event) => put(Array.from(event.currentTarget.selectedOptions, (option) => option.value))}>
          {param.choices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
        </select>
      );
      break;
    }
    case "color":
      if (value != null && !isColor(value)) {
        control = invalid;
        break;
      }
      control = value == null ? add(() => put("#000000")) : (
        <input type="color" className="cr-input" aria-label={label} value={value} onChange={(event) => put(event.target.value)} />
      );
      break;
    case "palette": {
      if (value != null && (!Array.isArray(value) || !value.every(isSwatch))) {
        control = invalid;
        break;
      }
      const entries = value == null ? [] : value;
      const update = (at: number, entry: Swatch) => put(entries.map((one, index) => index === at ? entry : one));
      control = (
        <>
          {entries.map((entry, index) => (
            <div className="cr-pair" key={index}>
              <input type="color" className="cr-input" aria-label={label} value={entry.color} onChange={(event) => update(index, { ...entry, color: event.target.value })} />
              <input type="number" className="cr-input mono" aria-label={t("lora.weight")} value={entry.weight} min={0} max={1} step="any"
                onChange={(event) => {
                  const weight = typedNumber(event.target.value, 0, 1, null);
                  if (typeof weight === "number") update(index, { ...entry, weight });
                }} />
              {remove(() => put(entries.filter((_, at) => at !== index)))}
            </div>
          ))}
          {add(() => put([...entries, { color: "#000000", weight: 1 }]))}
        </>
      );
      break;
    }
    case "rectangle":
      control = value == null ? add(() => put(whole())) : isRect(value) ? <RectFields value={value} put={put} /> : invalid;
      break;
    case "area": {
      if (value != null && (!Array.isArray(value) || !value.every(isRect))) {
        control = invalid;
        break;
      }
      const areas = value == null ? [] : value;
      control = (
        <>
          {areas.map((area, index) => (
            <div key={index}>
              <RectFields value={area} put={(rect) => put(areas.map((one, at) => at === index ? rect : one))} />
              {remove(() => put(areas.filter((_, at) => at !== index)))}
            </div>
          ))}
          {add(() => put([...areas, whole()]))}
        </>
      );
      break;
    }
  }
  return (
    <div className="cr-field">
      <div className="cr-field-head"><span className="cr-label">{label}</span><FieldDot model={model} field={field} />{comparison}</div>
      {control}
    </div>
  );
}

/** One setting the family describes: the control follows the kind of the setting. */
function Param({ model, param, state, label, missing }: { model: ModelCard; param: ParamSpec; state: ReturnType<typeof paramAvailability>; label: string; missing: boolean }) {
  const { t, i18n } = useTranslation();
  const field: FieldId = `raw.${param.key}`;
  const { follows, value, recommended } = useField(model, field);
  const language = i18n.resolvedLanguage ?? "en";
  if (state === "invalid") return <p className="cr-note warn" role="alert">{t("create.launch.problem.refused", { text: label })}</p>;
  const number = new Intl.NumberFormat(language, { maximumSignificantDigits: 21 });
  const format = (value: unknown, spec = param): string => {
    if (value == null) return t("create.form.engineOwn");
    if (typeof value === "number") return number.format(value);
    if (typeof value === "boolean") return t(value ? "privacy.on" : "privacy.off");
    if (spec.kind === "choice" && typeof value === "string") return choiceName(t, value);
    return typeof value === "string" ? value : JSON.stringify(value);
  };
  const help = [param.hint?.[language] ?? param.hint?.en];
  if (param.kind === "int" || param.kind === "float") {
    const { min, max } = param;
    if (min != null && max != null) help.push(t("create.form.help.range", { min: format(min), max: format(max) }));
    else if (min != null) help.push(`${t("grid.range.from")}: ${format(min)}`);
    else if (max != null) help.push(`${t("grid.range.to")}: ${format(max)}`);
  }
  if (follows != null && follows !== "") help.push(t("create.form.help.defaultValue", { value: format(follows) }));
  if (state === "disabled" && param.enabled_if) {
    const condition = param.enabled_if;
    const controller = model.params.find((other) => other.key === condition.key);
    if (!controller) return <p className="cr-note warn" role="alert">{t("create.launch.problem.refused", { text: label })}</p>;
    const name = paramName(controller, language);
    help.push(t("create.form.help.enabledWhen", { name, value: format(condition.equals, controller) }));
  }
  const hint = help.filter(Boolean).join(" ");
  const { min, max } = param;
  const ranged = (param.kind === "int" || param.kind === "float") && min != null && max != null && min < max;
  let compareValues = [value, recommended];
  if (param.kind === "bool") compareValues = [true, false];
  if (param.kind === "text") {
    compareValues = param.required
      ? compareValues.filter((entry) => typeof entry === "string" && entry.trim() !== "")
      : [value == null ? "" : value, recommended];
  }
  if (isStructured(param.kind)) compareValues = compareValues.map((entry) => entry == null ? entry : JSON.stringify(entry));
  const rawControl = { model, param, label, comparison: <CompareButton field={field} name={label} values={compareValues} /> };
  let control: ReactNode;
  switch (param.kind) {
    case "bool":
      control = <Switch {...rawControl} />;
      break;
    case "choice":
      control = <ChoiceField model={model} field={field} label={label} names={param.choices} />;
      break;
    case "int":
    case "float":
      control = ranged
        ? <RangeField model={model} field={field} label={label} min={min} max={max} step={param.step ?? (param.kind === "int" ? 1 : 0.1)} />
        : <Typed {...rawControl} />;
      break;
    case "text":
      control = <Typed {...rawControl} />;
      break;
    case "multi_select":
    case "color":
    case "palette":
    case "rectangle":
    case "area":
      control = <Structured {...rawControl} />;
      break;
    default:
      return <p className="cr-note warn" role="alert">{t("create.launch.problem.refused", { text: label })}</p>;
  }
  return (
    <fieldset className="min-w-0" disabled={state === "disabled"} aria-invalid={missing || undefined}
      onContextMenu={state !== "active" || param.kind === "choice" || ranged ? undefined
        : (event) => openFieldMenu(event, [{ label: t("grid.compareField", { name: label }), run: () => compare("value", field, compareValues) }])}>
      {hint && <legend><Hint label={label} text={hint} /></legend>}
      {control}
      {missing && <p className="cr-note warn" role="alert">{t("setup.required")}</p>}
    </fieldset>
  );
}

/** Advanced: the settings the model's family describes as data; a family that describes none has no such row. */
export function AdvancedRow({ model }: { model: ModelCard | undefined }) {
  const { t, i18n } = useTranslation();
  const settings = useSettings();
  const kept = useKept((s) => (model ? s.defaults[model.id] : undefined));
  if (!model || model.params.length === 0) return null;
  const language = i18n.resolvedLanguage ?? "en";
  const shown = model.params.map((param) => {
    const state = paramAvailability(param, model, settings, kept);
    const label = paramName(param, language);
    const value = valueOf(settings, model, kept, `raw.${param.key}`);
    const empty = value == null || (typeof value === "string" && value.trim() === "") || (Array.isArray(value) && value.length === 0);
    return { param, state, label, missing: state === "active" && param.required === true && empty };
  }).filter(({ state }) => state !== "hidden");
  if (shown.length === 0) return null;
  const firstMissing = shown.find(({ missing }) => missing);
  const changedFieldsNow = changedFields(settings, model, kept);
  const changed = shown.filter(({ param, state }) => state === "active" && changedFieldsNow.includes(`raw.${param.key}`)).length;
  return (
    <Row name={t("create.form.advanced")} summary={changed > 0 ? t("create.form.changedN", { n: changed }) : t("create.form.asModel")}
      collapsedSummary={firstMissing && t("create.form.help.requiredField" as ParseKeys, { name: firstMissing.label })} changed={changed > 0}>
      <div className="cr-label">{t("create.form.advanced")} <Hint text={t("create.form.hint.advanced")} /></div>
      {shown.map((entry) => <Param key={model.id + ":" + entry.param.key} model={model} {...entry} />)}
    </Row>
  );
}

/** "Until I stop": while on, the next task starts from the panel as it stands each time the last one ends. */
export function LoopRow() {
  const { t, i18n } = useTranslation();
  const loop = useCreate((s) => s.loop);
  const mode = useCreate((s) => s.mode);
  const canRefine = useCreate((s) => s.models.find((model) => model.id === s.modelId)?.caps.refine === true);
  const count = useCreate((s) => s.loopbackCount);
  const setForm = useCreate((s) => s.setForm);
  if (mode === "refine" && canRefine) {
    const label = t("create.feed.step.repeat");
    const flow = `${t("viewer.previous")} → ${t("create.launch.startPicture")}`;
    return (
      <div className="cr-loop">
        <div className="cr-label">{label} <Hint text={flow} /></div>
        <div className="cr-stepper mono" role="group" aria-label={label}>
          <button type="button" aria-label={t("create.fewer")} disabled={count <= 1} onClick={() => setForm({ loopbackCount: count - 1 })}><Minus size={15} /></button>
          <span>{new Intl.NumberFormat(i18n.language).format(count)}</span>
          <button type="button" aria-label={t("create.oneMore")} disabled={count >= MAX_LOOPBACK_COUNT} onClick={() => setForm({ loopbackCount: count + 1 })}><Plus size={15} /></button>
        </div>
      </div>
    );
  }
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
