import type { useCloudForm } from "./useCloudForm";
import { useTranslation } from "react-i18next";
import type { ModelCard, Size } from "../../../lib/art";
import { cloudChoiceKeys, type CloudField } from "../../../lib/cloudModels";
import { chooseFamilySize } from "./actions";
import { useField, useSize } from "./hooks";
import { accepts, reduced } from "./size";
import { SeedRow } from "./Rows";
import SizeMenu from "./SizeMenu";

type CloudKey = typeof cloudChoiceKeys[number];

function CloudChoice({ model, field, name }: { model: ModelCard; field: CloudField; name: CloudKey }) {
  const { value, put } = useField(model, `raw.${name}`);
  return <CloudSelect model={model} name={name} field={field} value={value} put={put} />;
}

export function CloudSelect({ model, field, name, value, put }: {
  model: ModelCard; field: CloudField; name: CloudKey; value: unknown; put: (value: unknown) => void;
}) {
  const { t } = useTranslation();
  const param = model.params.find(p => p.key === name);
  const allowed = param?.choices ?? [];
  const options = (field.options ?? []).filter(o => typeof o.value === "string" && allowed.includes(o.value));
  if (!options.length) return null;
  const index = options.findIndex(item => item.value === value);
  return <label className="cr-cloud-field">
    {t(`create.cloudControls.${name}`)}
    <select className="cr-input" name={name} value={index} onChange={e => put(options[Number(e.currentTarget.value)]?.value)}>
      {param?.default == null && !field.required && <option value={-1}>{t("settings.auto")}</option>}
      {options.map((item, i) => <option key={i} value={i}>{item.label}</option>)}
    </select>
  </label>;
}

function dimensions(value: unknown): Size | null {
  const pair = typeof value === "string" ? /^(\d+)x(\d+)$/.exec(value) : null;
  const item = pair ? { width: Number(pair[1]), height: Number(pair[2]) } : value;
  if (!item || typeof item !== "object" || !("width" in item) || !("height" in item)) return null;
  const { width, height } = item;
  return typeof width === "number" && typeof height === "number" && Number.isSafeInteger(width) && Number.isSafeInteger(height)
    && width > 0 && height > 0 ? { width, height } : null;
}

function CloudSize({ model, field }: { model: ModelCard; field: CloudField }) {
  const { t } = useTranslation();
  const size = useSize(model);
  const choices = (field.options ?? []).map(item => dimensions(item.value))
    .filter((item): item is Size => !!item && accepts(model.size, item));
  if (!choices.length) return null;
  const index = choices.findIndex(item => item.width === size?.width && item.height === size?.height);
  return <label className="cr-cloud-field">
    {t("create.size")}
    <select className="cr-input" value={index} onChange={e => {
      const next = choices[Number(e.currentTarget.value)];
      if (next) chooseFamilySize(reduced(next), next);
    }}>
      {index < 0 && <option disabled value={-1}>{t("create.chooseSize")}</option>}
      {choices.map((item, i) => <option key={i} value={i}>{item.width}×{item.height}</option>)}
    </select>
  </label>;
}

export default function CloudOptions({ model, schema, open, toggle }: {
  model: ModelCard; schema: ReturnType<typeof useCloudForm>; open: boolean; toggle: () => void;
}) {
  const { t } = useTranslation();
  if (schema.failed) return <div className="cr-note" role="alert">{t("create.cloudControls.failed")}{" "}
    <button type="button" className="cr-chip cr-small" onClick={schema.reload}>{t("create.cloudControls.retry")}</button>
  </div>;
  if (!schema.form) return null;
  const { fields } = schema.form;
  const selectors = cloudChoiceKeys.flatMap(name => {
    const field = fields.find(f => f.key === name && f.type === "select" && f.options?.length);
    if (!field || !model.params.some(param => param.key === name)) return [];
    return [<CloudChoice key={name} name={name} model={model} field={field} />];
  });
  // /images uses either ratio + resolution or a concrete size, never both.
  const size = !model.params.some(p => p.key === "aspect_ratio" || p.key === "resolution")
    && fields.find(field => field.key === "size");
  return <>
    {size && (size.type === "text" ? <SizeMenu model={model} open={open} toggle={toggle} /> : <CloudSize field={size} model={model} />)}
    {selectors}
    {fields.some(f => f.key === "seed") && <SeedRow />}
  </>;
}
