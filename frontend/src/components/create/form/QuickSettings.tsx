import { offerLabel } from "../cloudChoices";
import { familyCoverUrl } from "../../../lib/familyCovers";
import { modelChoiceLabel, modelLabel, modelQuant } from "../modelLabel";
import { useTranslation } from "react-i18next";
import { Box, ChevronDown, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import Popover from "../prompt/Popover";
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
function Choice({ label, value, items, change, model = false, card, display }: {
  label: string; value: string; items: { id: string; text: string; disabled?: boolean }[];
  change: (id: string) => void; model?: boolean; card?: ModelCard; display?: string;
}) {
  const selected = items.find(item => item.id === value)?.text ?? value;
  const current = display ?? selected;
  const quant = modelQuant(card);
  const cover = card && familyCoverUrl(card.family, card.id);
  return (
    <label className={model ? "cr-choice cr-choice-model" : "cr-choice mono"} title={`${label}: ${selected}`}>
      {model && (cover ? <img className="cr-cover" src={cover} alt="" /> : <Box size={15} aria-hidden="true" />)}
      <span aria-hidden="true">{current}</span>
      {quant && <small className="mono cr-quant" aria-hidden="true">{quant}</small>}
      <ChevronDown size={13} aria-hidden="true" />
      <select aria-label={label} value={value} onChange={e => change(e.currentTarget.value)}>
        {items.map(item => <option key={item.id} value={item.id} disabled={item.disabled}>{item.text}</option>)}
      </select>
    </label>
  );
}

export default function QuickSettings({ model, hidden, compact }: { model?: ModelCard; hidden: boolean; compact?: boolean }) {
  const [opened, setOpened] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const open = opened && compact && !hidden;
  // A hidden or expanded bar must not reopen a stale compact popover.
  if (opened && !open) setOpened(false);
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      if (event.target instanceof Node && !button.current?.contains(event.target) && !content.current?.parentElement?.contains(event.target)) setOpened(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setOpened(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("focusin", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("focusin", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const { t, i18n } = useTranslation();
  const models = useCreate(s => s.models);
  const cloud = useCreate(s => s.cloudCreate) || model?.place === "cloud";
  const aspect = useCreate(s => s.aspect);
  const { count, size, maxCount } = useBatch();
  const set = useCreate(s => s.set);
  const custom = useKept(s => s.aspects);
  const ratios = [...new Set([...(model ? canonicalSizes(model).map(item => item.aspect) : ASPECTS), ...custom.map(item => item.ratio), aspect])];
  const choices = models.map(card => ({ id: card.id, text: [modelChoiceLabel(card, models), offerLabel(card, t, i18n.language)].filter(Boolean).join(" · "), disabled: !!card.unavailable }));
  if (!model) choices.unshift({ id: "", text: t("create.noModel"), disabled: true });
  const controls = (
    <div ref={content} className={`cr-sum${hidden ? " off" : ""}`} inert={hidden}>
      <Choice model card={model} display={model && modelLabel(model, models)} label={t("create.chooseModel")} value={model?.id ?? ""} items={choices} change={modelId => set({ modelId })} />
      {!cloud && <Choice label={t("create.form.aspects")} value={aspect} items={ratios.map(id => ({ id, text: id }))} change={chooseAspect} />}
      {model && !cloud && <SizePicker model={model} />}
      <Quantity compact multiplier={size} label={t(size === 1 ? "batching.pictures" : "batching.count")}
        value={count} max={maxCount} onChange={count => set({ count })}
        description={size > 1 ? `${count}×${size} · ${t("batching.total", { total: count * size })}` : undefined} />
    </div>
  );
  if (!compact || hidden) return controls;
  const label = t("create.settings");
  return <>
    <button ref={button} type="button" className="cr-icon cr-quick-open" title={label} aria-label={label}
      aria-haspopup="dialog" aria-expanded={!!open} onClick={() => setOpened(!open)}>
      <SlidersHorizontal size={16} />
    </button>
    {open && <Popover anchor={button} className="cr-quick-pop" role="dialog" label={label} align="right" focus>
      {controls}
    </Popover>}
  </>;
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
