import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../../lib/art";
import { useEscapeLayer } from "../../../lib/escape";
import Hint from "../../Hint";
import { followDefault, makeDefault, setField } from "./actions";
import { choiceName } from "./paramNames";
import { useField } from "./hooks";
import { typedNumber, type FieldId } from "./settings";
import type { TFunction } from "i18next";
import CompareButton from "../sections/grid/CompareButton";
import { compare } from "../sections/grid/entry";
import { openFieldMenu, type FieldItem } from "../sections/grid/fieldMenuStore";

/** The dot of a field that differs from its default or has the person's own default; a click offers the ways back. */
/** The context menu of a field: Compare values first, then what the field's dot offers. */
function fieldItems(t: TFunction, field: FieldId, label: string, values: unknown[], changed: boolean, own: boolean): FieldItem[] {
  return [
    { label: t("grid.compareField", { name: label }), run: () => compare("value", field, values) },
    ...(changed ? [{ label: t("create.form.reset"), run: () => setField(field, undefined) }, { label: t("create.form.makeDefault"), run: () => makeDefault(field) }] : []),
    ...(own ? [{ label: t("create.form.followDefault"), run: () => followDefault(field) }] : []),
  ];
}

export function FieldDot({ model, field }: { model: ModelCard; field: FieldId }) {
  const { t } = useTranslation();
  const { changed, own } = useField(model, field);
  const [open, setOpen] = useState(false);
  useEscapeLayer(() => setOpen(false), open && (changed || own), false);
  if (!changed && !own) return null;
  const label = t(changed ? "create.form.dotChanged" : "create.form.dotOwn");
  return (
    <span className="cr-dotbox">
      <button type="button" className={`cr-dot-btn${changed ? "" : " own"}`} title={label} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="cr-dot" />
      </button>
      {open && (
        <span className="cr-dot-menu" role="menu">
          {changed && <button type="button" role="menuitem" onClick={() => { setField(field, undefined); setOpen(false); }}>{t("create.form.reset")}</button>}
          {changed && <button type="button" role="menuitem" onClick={() => { makeDefault(field); setOpen(false); }}>{t("create.form.makeDefault")}</button>}
          {own && <button type="button" role="menuitem" onClick={() => { followDefault(field); setOpen(false); }}>{t("create.form.followDefault")}</button>}
        </span>
      )}
    </span>
  );
}

type Mark = { value: number; label: string };

/** A slider with its number beside it, the mark of the model's recommended value and the dot of a change. */
export function RangeField({ model, field, label, hint, min, max, step, marks }: { model: ModelCard; field: FieldId; label: string; hint?: string; min: number; max: number; step: number; marks?: Mark[] }) {
  const { t } = useTranslation();
  const { value, recommended, put, changed, own } = useField(model, field);
  const items = fieldItems(t, field, label, [value, recommended], changed, own);
  // what is being typed lives here until the box is left, so it can be emptied and typed again
  const [editing, setDraft] = useState<{ text: string; value: unknown } | null>(null);
  // A keyboard recall can replace the number without blurring this input.
  const draft = editing && editing.value === value ? editing.text : null;
  const shown = typeof value === "number" ? value : min;
  const most = Math.max(max, shown);
  // the centre of the slider's thumb travels between the two ends less half a thumb each
  const place = (at: number) => `calc(8px + (100% - 16px) * ${Math.min(1, Math.max(0, (at - min) / (most - min)))})`;
  const refused = draft !== null && typedNumber(draft, min, max, step) === "outside" ? draft.trim() : null;
  const typed = (text: string) => {
    const number = typedNumber(text, min, max, step);
    setDraft({ text, value: typeof number === "number" ? number : value });
    if (typeof number === "number") put(number);
  };
  return (
    <div className="cr-field" onContextMenu={(event) => openFieldMenu(event, items)}>
      <div className="cr-field-head">
        <span className="cr-label">{label}</span>
        {hint && <Hint label={label} text={hint} />}
        <FieldDot model={model} field={field} />
        <CompareButton field={field} values={[value, recommended]} name={label} />
        <span className="cr-grow" />
        <input className="cr-input cr-num mono" type="number" min={min} max={max} step={step} value={draft ?? (typeof value === "number" ? value : "")} aria-label={label} aria-invalid={refused !== null}
          onChange={(event) => typed(event.target.value)} onBlur={() => setDraft(null)} />
      </div>
      {refused !== null && <div className="cr-note warn" role="alert">{t("create.form.numberOutside", { value: refused, min, max })}</div>}
      <div className="cr-range" data-marked={marks ? true : undefined}>
        <input type="range" min={min} max={most} step={step} value={shown} aria-label={label} onChange={(event) => { setDraft(null); put(Number(event.target.value)); }} />
        {marks?.map(mark => (
          <button key={mark.value} type="button" className="cr-scale-mark mono" style={{ left: place(mark.value) }}
            title={mark.label} aria-label={mark.label + " " + mark.value} aria-pressed={shown === mark.value}
            onClick={() => { setDraft(null); put(mark.value); }}>{mark.value}</button>
        ))}
        {typeof recommended === "number" && !marks?.some(mark => mark.value === recommended) && (
          <button type="button" className="cr-rec" style={{ left: place(recommended) }} title={t("create.form.recommended", { value: recommended })} aria-label={t("create.form.recommended", { value: recommended })} onClick={() => { setDraft(null); put(recommended); }} />
        )}
      </div>

    </div>
  );
}

/** A list of names with the dot of a change; `own` words the entry that leaves the choice to the engine. */
export function ChoiceField({ model, field, label, hint, names, own }: { model: ModelCard; field: FieldId; label: string; hint?: string; names: string[]; own?: string }) {
  const { t } = useTranslation();
  const { value, follows, recommended, put, changed, own: followsOwn } = useField(model, field);
  const items = fieldItems(t, field, label, [value, recommended], changed, followsOwn);
  const display = (name: string) => field.startsWith("raw.") ? choiceName(t, name) : name;
  const listed = typeof value === "string" && names.includes(value);
  // a value the list does not name is shown as it is, not as the first name of the list
  const unnamed = listed ? null : value == null ? own ?? t("create.form.asModel") : String(value);
  return (
    <div className="cr-field" onContextMenu={(event) => openFieldMenu(event, items)}>
      <div className="cr-field-head">
        <span className="cr-label">{label}</span>
        {hint && <Hint label={label} text={hint} />}
        <FieldDot model={model} field={field} />
        <CompareButton field={field} values={[value, recommended]} name={label} />
      </div>
      <select className="cr-input mono" value={listed ? value : ""} aria-label={label} onChange={(event) => put(event.target.value === "" ? undefined : event.target.value)}>
        {unnamed !== null ? <option value="">{unnamed}</option> : follows == null && own !== undefined && <option value="">{own}</option>}
        {names.map((name) => <option key={name} value={name}>{name === recommended ? t("create.form.recommendedName", { name: display(name) }) : display(name)}</option>)}
      </select>
    </div>
  );
}
