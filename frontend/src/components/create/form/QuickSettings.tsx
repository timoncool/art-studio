import { modelLabel } from "../modelLabel";
import { useTranslation } from "react-i18next";
import { Box, ChevronDown } from "lucide-react";
import { ASPECTS, type ModelCard, type Size } from "../../../lib/art";
import Quantity from "./Quantity";
import { useBatch } from "./useBatch";
import { useCreate } from "../createStore";
import { chooseAspect, chooseBudget, chooseFamilySize } from "./actions";
import { accepts, budgetsFor, canonicalSizes, size2k, sizeAt, smallSizes } from "./size";
import { useSize } from "./hooks";
import { useKept } from "./kept";

const dimensions = (size: Size) => `${size.width}×${size.height}`;

// A native select keeps keyboard navigation, type-ahead and the touch picker.
function Choice({ label, value, items, change, model = false }: {
  label: string; value: string; items: { id: string; text: string; disabled?: boolean }[];
  change: (id: string) => void; model?: boolean;
}) {
  const current = items.find(item => item.id === value)?.text ?? value;
  return (
    <label className={model ? "cr-choice cr-choice-model" : "cr-choice mono"} title={`${label}: ${current}`}>
      {model && <Box size={15} aria-hidden="true" />}
      <span aria-hidden="true">{current}</span><ChevronDown size={13} aria-hidden="true" />
      <select aria-label={label} value={value} onChange={e => change(e.currentTarget.value)}>
        {items.map(item => <option key={item.id} value={item.id} disabled={item.disabled}>{item.text}</option>)}
      </select>
    </label>
  );
}

export default function QuickSettings({ model, hidden }: { model?: ModelCard; hidden: boolean }) {
  const { t } = useTranslation();
  const models = useCreate(s => s.models);
  const aspect = useCreate(s => s.aspect);
  const { count, size, maxCount } = useBatch();
  const set = useCreate(s => s.set);
  const custom = useKept(s => s.aspects);
  const ratios = [...new Set([...(model ? canonicalSizes(model).map(item => item.aspect) : ASPECTS), ...custom.map(item => item.ratio), aspect])];
  const choices = models.map(card => ({ id: card.id, text: modelLabel(card, models), disabled: !!card.unavailable }));
  if (!model) choices.unshift({ id: "", text: t("create.noModel"), disabled: true });
  return (
    <div className={`cr-sum${hidden ? " off" : ""}`} inert={hidden}>
      <Choice model label={t("create.chooseModel")} value={model?.id ?? ""} items={choices} change={modelId => set({ modelId })} />
      <Choice label={t("create.form.aspects")} value={aspect} items={ratios.map(id => ({ id, text: id }))} change={chooseAspect} />
      {model && <SizePicker model={model} />}
      <Quantity compact multiplier={size} label={t(size === 1 ? "batching.pictures" : "batching.count")}
        value={count} max={maxCount} onChange={count => set({ count })}
        description={size > 1 ? `${count}×${size} · ${t("batching.total", { total: count * size })}` : undefined} />
    </div>
  );
}

export function SizePicker({ model }: { model: ModelCard }) {
  const { t } = useTranslation();
  const aspect = useCreate(s => s.aspect);
  const size = useSize(model);
  if (!size) return null;
  const options = new Map<string, () => void>();
  for (const budget of [null, ...budgetsFor(model), "2k" as const]) {
    const item = budget === "2k" ? size2k(model.size, aspect) : sizeAt(model, aspect, budget);
    if (item && accepts(model.size, item) && !options.has(dimensions(item))) options.set(dimensions(item), () => chooseBudget(budget));
  }
  for (const item of smallSizes(model.size, aspect)) {
    if (!options.has(dimensions(item))) options.set(dimensions(item), () => chooseFamilySize(aspect, item));
  }
  const current = dimensions(size);
  const items = [...options.keys()].sort((a,b) => parseInt(a) - parseInt(b)).map(id => ({ id, text: id }));
  if (!options.has(current)) items.unshift({ id: current, text: current });
  return <Choice label={t("create.chooseSize")} value={current} items={items}
    change={id => options.get(id)?.()} />;
}
