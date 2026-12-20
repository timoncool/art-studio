import PromptVoice from "../../../voice/PromptVoice";
import { choiceName, isPromptParam, paramName } from "../../form/paramNames";
import { modelLabel } from "../../modelLabel";
import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUp, Plus, X } from "lucide-react";
import type { ModelCard } from "../../../../lib/art";
import { fmtMemory } from "../../../../lib/format";
import { axisCount, cellCount, rangeValues } from "../../../../lib/grids";
import Hint from "../../../Hint";
import { currentGridPlan, useCreate } from "../../createStore";
import { span } from "../../launch";
import { useSections } from "../../sections";
import { useLora } from "../lora/store";
import { fieldsNow, promptNow } from "./fields";
import { planProblems } from "./index";
import { axisOf, canAddAxis, fragmentsOf, isNumeric, rawTextLabel, type Draft, type Field, type What } from "./logic";
import { EMPTY_FOCUS, useGrid } from "./store";
import "./grid.css";

const PLACES = ["grid.place.columns", "grid.place.rows", "grid.place.pages"] as const;

/** What an axis compares, as one value of the picker: `value:<field>`, `lora:<asset>` or the kind. */
const choiceOf = (draft: Draft) => (draft.what === "value" ? `value:${draft.field}` : draft.what === "lora_weight" ? `lora:${draft.asset}` : draft.what);

function fromChoice(choice: string): Partial<Draft> {
  if (choice.startsWith("value:")) return { what: "value", field: choice.slice(6), asset: "", values: [], how: "list" };
  if (choice.startsWith("lora:")) return { what: "lora_weight", asset: choice.slice(5), field: "", values: [], how: "range", range: { from: "0", to: "1", step: "0.25" } };
  return { what: choice as What, field: "", asset: "", values: [], fragments: [], find: "" };
}

/** Values as chips: Enter adds what is typed; for numbers a comma or a space also separates, and a pasted list is split. */
function Chips({ values, onChange, numbers, label, placeholder, focus, textKind, voiceKey }: {
  values: string[]; onChange: (values: string[]) => void; numbers: boolean; label: string; placeholder: string; focus: boolean;
  textKind?: "required" | "optional"; voiceKey?: string;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (focus) input.current?.focus(); }, [focus]);
  const split = (typed: string) => textKind
    ? [typed]
    : (numbers ? typed.split(/[,;\s]+/) : [typed]).map((one) => one.trim()).filter(Boolean);
  const canAdd = textKind === "optional" || text.trim() !== "";
  const add = (typed: string) => {
    const more = split(typed).filter((one) => !values.includes(one));
    if (more.length) onChange([...values, ...more]);
    setText("");
  };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" || (numbers && event.key === ",")) {
      event.preventDefault();
      if (canAdd) add(text);
    } else if (event.key === "Backspace" && text === "" && values.length) {
      onChange(values.slice(0, -1));
    }
  };
  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    if (!numbers) return;
    event.preventDefault();
    add(text + event.clipboardData.getData("text"));
  };
  return (
    <div className="gr-chips" onBlur={event => {
      // Moving from the draft to the microphone is not a commit. Preserve the
      // typed prefix until the whole replacement control loses focus.
      if (voiceKey && !textKind && text.trim() &&
          !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) add(text);
    }}>
      {values.map((value) => {
        const shown = textKind ? rawTextLabel(value) : value;
        return (
          <span key={value} className="gr-chip">
            <span className={textKind ? "gr-text-value" : numbers ? "mono" : undefined}>{shown}</span>
            <button type="button" className="gr-x" aria-label={t("grid.removeValue", { value: shown })} onClick={() => onChange(values.filter((one) => one !== value))}><X size={12} /></button>
          </span>
        );
      })}
      <input ref={input} className="gr-type" value={text} aria-label={label} placeholder={values.length ? "" : placeholder}
        inputMode={numbers ? "decimal" : undefined} onChange={(event) => setText(event.target.value)} onKeyDown={onKey} onPaste={onPaste}
        onBlur={() => { if (!voiceKey && !textKind && text.trim()) add(text); }} />
      {voiceKey && <PromptVoice fieldKey={voiceKey} label={label} value={text} onChange={setText} />}
      {(textKind || (voiceKey && canAdd)) && <button type="button" className="cr-chip cr-small" disabled={!canAdd || values.includes(text)} onClick={() => add(text)}>{t("lora.picker.add")}</button>}
    </div>
  );
}

function RangeEditor({ draft, focus }: { draft: Draft; focus: boolean }) {
  const { t } = useTranslation();
  const update = useGrid((s) => s.update);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { if (focus) first.current?.focus(); }, [focus]);
  const { from, to, step } = draft.range;
  const values = [from, to, step].some((one) => one.trim() === "") ? [] : rangeValues({ from: Number(from), to: Number(to), step: Number(step) });
  const put = (key: "from" | "to" | "step", value: string) => update(draft.id, { range: { ...draft.range, [key]: value } });
  return (
    <>
      <div className="gr-range">
        {(["from", "to", "step"] as const).map((key) => (
          <label key={key}>
            <span className="cr-muted">{t(`grid.range.${key}`)}</span>
            <input ref={key === "from" ? first : undefined} className="cr-input cr-num mono" type="number" value={draft.range[key]} onChange={(event) => put(key, event.target.value)} />
          </label>
        ))}
      </div>
      {values.length > 0 && <div className="cr-muted gr-line mono">{t("grid.range.values", { list: values.join(", "), count: values.length })}</div>}
    </>
  );
}

function Checks({ names, chosen, onChange, label, focus }: { names: { id: string; name: string; note?: string }[]; chosen: string[]; onChange: (chosen: string[]) => void; label: string; focus?: boolean }) {
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { if (focus) first.current?.focus(); }, [focus]);
  return (
    <fieldset className="gr-checks" aria-label={label}>
      {names.map((one, index) => (
        <label key={one.id} className="gr-check">
          <input ref={index === 0 ? first : undefined} type="checkbox" checked={chosen.includes(one.id)} onChange={(event) => onChange(event.target.checked ? [...chosen, one.id] : chosen.filter((id) => id !== one.id))} />
          <span>{one.name}</span>
          {one.note && <small className="cr-muted">{one.note}</small>}
        </label>
      ))}
    </fieldset>
  );
}

function Values({ draft, field, model, focus, invalid }: { draft: Draft; field: Field | undefined; model: ModelCard | undefined; focus: boolean; invalid: boolean }) {
  const { t, i18n } = useTranslation();
  const update = useGrid((s) => s.update);
  const models = useCreate((s) => s.models);
  const prompt = useCreate((s) => s.prompt);
  const scope = useCreate(s => "grid:" + s.activeTask + ":" + s.activeUnit + ":" + draft.id);

  const structured = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (focus) structured.current?.focus(); }, [focus]);
  const set = (values: string[]) => update(draft.id, { values });
  const listOrRange = (
    <div className="cr-seg" role="group" aria-label={t("grid.how")}>
      {(["list", "range"] as const).map((how) => (
        <button key={how} type="button" className={draft.how === how ? "on" : ""} aria-pressed={draft.how === how} onClick={() => update(draft.id, { how })}>{t(`grid.how${how === "list" ? "List" : "Range"}`)}</button>
      ))}
    </div>
  );
  if (draft.what === "model") {
    const usable = models.filter((card) => !card.unavailable && card.place === "local");
    return (
      <>
        <Checks label={t("grid.what.model")} chosen={draft.values} onChange={set} names={usable.map((card) => ({ id: card.id, name: modelLabel(card, models), note: card.id === model?.id ? t("grid.current") : undefined }))} />
        <small className="cr-muted">{t("grid.modelOwn")}</small>
      </>
    );
  }
  if (draft.what === "matrix" || draft.what === "drop") {
    const fragments = fragmentsOf(prompt);
    if (fragments.length === 0) return <small className="cr-muted">{t("grid.noFragments")}</small>;
    const most = draft.what === "matrix" ? 5 : 11;
    return (
      <>
        <div className="gr-frags" role="group" aria-label={t(`grid.what.${draft.what}`)}>
          {fragments.map((fragment) => {
            const on = draft.fragments.includes(fragment);
            return (
              <button key={fragment} type="button" className={`cr-chip gr-frag${on ? " on" : ""}`} aria-pressed={on}
                onClick={() => update(draft.id, { fragments: on ? draft.fragments.filter((one) => one !== fragment) : [...draft.fragments, fragment] })}>{fragment}</button>
            );
          })}
        </div>
        <small className="cr-muted">{t("grid.fragmentsCount", { chosen: draft.fragments.length, most, pictures: draft.fragments.length ? axisCount({ kind: draft.what, fragments: draft.fragments }) : 0 })}</small>
      </>
    );
  }
  if (draft.what === "replace") {
    return (
      <>
        <div className="flex items-end gap-2">
          <label className="gr-find min-w-0 flex-1">
            <span className="cr-muted">{t("grid.find")}</span>
            <input className="cr-input" value={draft.find} autoFocus={focus} onChange={(event) => update(draft.id, { find: event.target.value })} placeholder={t("grid.findHint")} />
          </label>
          <PromptVoice fieldKey={scope + ":find"} value={draft.find} label={t("grid.find")}
            onChange={next => update(draft.id, { find: next })} />
        </div>
        <Chips values={draft.values} onChange={set} numbers={false} voiceKey={scope + ":replace"}
          label={t("grid.replaceWith")} placeholder={t("grid.replaceHint")} focus={false} />
      </>
    );
  }
  if (draft.what === "lora_weight") {
    return (
      <>
        {listOrRange}
        {draft.how === "range" ? <RangeEditor draft={draft} focus={focus} /> : <Chips values={draft.values} onChange={set} numbers label={t("grid.values")} placeholder="0, 0.5, 1" focus={focus} />}
      </>
    );
  }
  if (!field) return null;
  if (field.kind === "name" || field.kind === "choice") {
    const names = field.kind === "name" ? field.names : field.param.choices;
    return <Checks label={t("grid.values")} chosen={draft.values} onChange={set} names={names.map((id) => ({ id, name: field.kind === "choice" ? choiceName(t, id) : id }))} focus={focus} />;
  }
  if (field.kind === "bool") {
    const names = [{ id: "true", name: t("privacy.on") }, { id: "false", name: t("privacy.off") }];
    return <Checks label={t("grid.values")} chosen={draft.values} onChange={set} names={names} focus={focus} />;
  }
  if (isNumeric(field)) {
    return (
      <>
        {listOrRange}
        {draft.how === "range" ? <RangeEditor draft={draft} focus={focus} /> : <Chips values={draft.values} onChange={set} numbers label={t("grid.values")} placeholder={t("grid.numbersHint")} focus={focus} />}
      </>
    );
  }
  if (field.kind === "size" || field.kind === "text" || field.kind === "color") {
    const placeholder = field.kind === "size" ? t("grid.sizesHint") : field.kind === "color" ? "#000000" : t("grid.values");
    const textKind = field.kind === "text" ? (field.param.required ? "required" : "optional") : undefined;
    return <Chips key={field.id} values={draft.values} onChange={set} numbers={field.kind === "size"} textKind={textKind}
      voiceKey={field.kind === "text" && isPromptParam(field.param) ? scope + ":" + model?.id + ":" + field.id : undefined}
      label={field.kind === "text" && isPromptParam(field.param) ? paramName(field.param, i18n.resolvedLanguage ?? "en") : t("grid.values")}
      placeholder={placeholder} focus={focus} />;
  }
  const rect = { x: 0, y: 0, w: 1, h: 1 };
  const example = field.kind === "multi_select" ? field.param.choices.slice(0, 1)
    : field.kind === "palette" ? [{ color: "#000000", weight: 1 }]
      : field.kind === "area" ? [rect] : rect;
  return (
    <label className="gr-what">
      <span className="cr-muted">{t("prompts.wildcards.values")}</span>
      <textarea ref={structured} className="cr-input gr-json mono" rows={3} aria-invalid={invalid}
        value={draft.values.join("\n")} placeholder={JSON.stringify(example)} onChange={(event) => set(event.target.value.split("\n"))} />
      {field.kind === "multi_select" && <small className="cr-muted">{field.param.choices.join(", ")}</small>}
    </label>
  );
}

function AxisCard({ draft, at, model, fields }: { draft: Draft; at: number; model: ModelCard | undefined; fields: Field[] }) {
  const { t, i18n } = useTranslation();
  const update = useGrid((s) => s.update);
  const remove = useGrid((s) => s.remove);
  const earlier = useGrid((s) => s.earlier);
  const focus = useGrid((s) => s.focus === draft.id);
  const entries = useLora((s) => s.entries);
  const loras = entries.filter((entry) => entry.enabled);
  const select = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (!focus) return;
    if (draft.what === "value" && !draft.field) select.current?.focus();
    useGrid.getState().focused();
  }, [focus, draft.what, draft.field]);
  const field = fields.find((one) => one.id === draft.field);
  const made = axisOf(draft, fields, promptNow());
  const place = t(PLACES[at]);
  const label = (one: Field) => "param" in one ? paramName(one.param, i18n.resolvedLanguage ?? "en") : "key" in one.label ? t(one.label.key) : one.label.text;
  return (
    <section className="gr-axis" aria-label={place}>
      <div className="gr-axis-head">
        <span className="cr-kick">{place}</span>
        <span className="cr-grow" />
        {"axis" in made && <span className="cr-muted mono">{t("grid.valuesN", { count: axisCount(made.axis) })}</span>}
        <button type="button" className="cr-icon" disabled={at === 0} title={t("grid.earlier")} aria-label={t("grid.earlierOf", { place })} onClick={() => earlier(draft.id)}><ArrowUp size={14} /></button>
        <button type="button" className="cr-icon" title={t("grid.removeAxis")} aria-label={t("grid.removeAxisOf", { place })} onClick={() => remove(draft.id)}><X size={14} /></button>
      </div>
      <label className="gr-what">
        <span className="cr-muted">{t("grid.what.label")}</span>
        <select ref={select} className="cr-input" value={choiceOf(draft)} onChange={(event) => update(draft.id, fromChoice(event.target.value))}>
          {draft.what === "value" && !draft.field && <option value="value:">{t("grid.what.choose")}</option>}
          <optgroup label={t("grid.what.value")}>
            {fields.map((one) => <option key={one.id} value={`value:${one.id}`}>{label(one)}</option>)}
          </optgroup>
          <option value="model">{t("grid.what.model")}</option>
          {loras.length > 0 && (
            <optgroup label={t("grid.what.lora_weight")}>
              {loras.map((entry) => <option key={entry.asset} value={`lora:${entry.asset}`}>{entry.name}</option>)}
            </optgroup>
          )}
          <optgroup label={t("grid.what.prompt")}>
            <option value="replace">{t("grid.what.replace")}</option>
            <option value="matrix">{t("grid.what.matrix")}</option>
            <option value="drop">{t("grid.what.drop")}</option>
          </optgroup>
        </select>
      </label>
      <Values key={choiceOf(draft)} draft={draft} field={field} model={model} focus={focus} invalid={"wrong" in made && made.wrong.key !== "grid.wrong.noValues"} />
      {"wrong" in made && (draft.values.length > 0 || draft.fragments.length > 0 || draft.find || draft.range.from) && (
        <div className="cr-note warn" role="alert">{t(made.wrong.key, made.wrong.values ?? {})}</div>
      )}
    </section>
  );
}

function PlanLine({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  useSections((s) => s.revision + s.shown);
  const plan = useCreate(currentGridPlan);
  if (!plan) return null;
  if (plan.state === "asking") return <div className="cr-muted gr-line" aria-busy="true">{t("grid.plan.asking")}</div>;
  const problems = planProblems(plan, model).map(({ id, blocks, words, fix }) => (
    <div key={id} className={blocks ? "cr-note warn" : "cr-note"} role={blocks ? "alert" : undefined}>
      {t(words.key, words.values ?? {})}
      {fix && <button type="button" className="cr-chip cr-small" onClick={fix.run}>{t(fix.words.key, fix.words.values ?? {})}</button>}
    </div>
  ));
  if (plan.state === "refused") return <>{problems}</>;
  const { cells, seconds, seconds_unknown: unknown, vram_bytes: vram, model_loads: loads } = plan.plan;
  const time = span(seconds);
  const parts = [
    t("grid.plan.pictures", { count: cells }),
    seconds > 0 ? t(unknown > 0 ? "grid.plan.timeAtLeast" : "grid.plan.time", { time: t(time.key, time.values ?? {}) }) : t("grid.plan.timeUnknown"),
    vram > 0 ? t("grid.plan.memory", { size: fmtMemory(vram) }) : null,
    loads > 1 ? t("grid.plan.loads", { count: loads }) : null,
  ].filter(Boolean);
  return (
    <>
      <div className="gr-line gr-plan" role="status">{parts.join(" · ")}</div>
      {problems}
    </>
  );
}

export default function Body({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const on = useGrid((s) => s.on);
  const drafts = useGrid((s) => s.drafts);
  const add = useGrid((s) => s.add);
  const setOn = useGrid((s) => s.setOn);
  const focusEmpty = useGrid((s) => s.focus === EMPTY_FOCUS);
  const firstStart = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focusEmpty) return;
    firstStart.current?.focus();
    useGrid.getState().focused();
  }, [focusEmpty]);
  useCreate((s) => s.prompt);
  const fields = fieldsNow(model);
  const made = drafts.map((draft) => axisOf(draft, fields, promptNow()));
  const counts = made.flatMap((one) => ("axis" in one ? [axisCount(one.axis)] : []));
  const total = counts.length === drafts.length && counts.length > 0 ? cellCount(made.flatMap((one) => ("axis" in one ? [one.axis] : []))) : null;
  return (
    <div className="gr-body">
      <div className="gr-head">
        <label className="gr-on">
          <input type="checkbox" role="switch" checked={on} disabled={drafts.length === 0} onChange={(event) => setOn(event.target.checked)} />
          <span>{t("grid.on")}</span>
        </label>
        <Hint text={t("grid.hint")} />
      </div>
      {drafts.length === 0 ? (
        <div className="gr-empty">
          <p className="cr-muted">{t("grid.empty")}</p>
          <div className="gr-starts">
            <button ref={firstStart} type="button" className="cr-chip" onClick={() => add("value", "steps")}><Plus size={14} />{t("grid.start.value")}</button>
            <button type="button" className="cr-chip" onClick={() => add("model", "", model ? [model.id] : [])}><Plus size={14} />{t("grid.start.model")}</button>
            <button type="button" className="cr-chip" onClick={() => add("matrix")}><Plus size={14} />{t("grid.start.words")}</button>
          </div>
        </div>
      ) : (
        drafts.map((draft, at) => <AxisCard key={draft.id} draft={draft} at={at} model={model} fields={fields} />)
      )}
      {drafts.length > 0 && canAddAxis(drafts) && (
        <button type="button" className="cr-chip gr-add" onClick={() => add("value")}><Plus size={14} />{t("grid.addAxis")}</button>
      )}
      {total !== null && (
        <div className="gr-line gr-total mono">{t(drafts.some((draft) => draft.what === "value" && draft.field === "seed") ? "grid.totalSeeds" : "grid.total", { formula: counts.join(" × "), count: total })}</div>
      )}
      {on && <PlanLine model={model} />}
    </div>
  );
}
