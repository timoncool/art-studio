import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Minus, Plus } from "lucide-react";

type Props = {
  label: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
  description?: string;
  disabled?: boolean;
  compact?: boolean;
  multiplier?: number;
};

/** The number field is the only tab stop. Never publish an empty or invalid recipe. */
export default function Quantity({ label, value, max, onChange, description, disabled, compact, multiplier = 1 }: Props) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<{ text: string; value: number; max: number } | null>(null);
  const pending = !disabled && draft?.value === value && draft.max === max ? draft.text : null;
  const apply = (next: number) => {
    setDraft(null);
    const bounded = Math.max(1, Math.min(max, next));
    if (bounded !== value) onChange(bounded);
  };
  const commit = () => {
    if (pending !== null) apply(pending === "" ? value : Number(pending));
  };
  const step = (delta: number) => {
    input.current?.focus({ preventScroll: true });
    apply(value + delta);
  };
  return (
    <div className={compact ? "cr-quantity cr-quantity-compact" : "cr-quantity"}>
      {!compact && <span className="cr-label">{label}</span>}
      <div className="cr-stepper mono" role="group" aria-label={label} title={description ?? label}>
        <button type="button" tabIndex={-1} aria-label={t("create.fewer")} disabled={disabled || value <= 1}
          onMouseDown={e => e.preventDefault()} onClick={() => step(-1)}><Minus size={14} aria-hidden="true" /></button>
        <input ref={input} type="number" min={1} max={max} step={1} inputMode="numeric"
          aria-label={label} aria-description={description} aria-invalid={pending !== null}
          value={pending ?? value} disabled={disabled}
          onChange={e => {
            const text = e.currentTarget.value;
            if (!/^\d*$/.test(text)) return;
            const n = Number(text);
            if (n >= 1 && n <= max) apply(n);
            else setDraft({ text, value, max });
          }}
          onBlur={commit}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
            switch (e.key) {
              case "ArrowUp": apply(value + 1); break;
              case "ArrowDown": apply(value - 1); break;
              case "Home": apply(1); break;
              case "End": apply(max); break;
              case "Enter": commit(); break;
              case "Escape":
                if (pending === null) return;
                setDraft(null);
                break;
              default: return;
            }
            e.preventDefault();
            e.stopPropagation();
          }} />
        {multiplier > 1 && <span className="cr-muted" aria-hidden="true">×{multiplier}</span>}
        <button type="button" tabIndex={-1} aria-label={t("create.oneMore")} disabled={disabled || value >= max}
          onMouseDown={e => e.preventDefault()} onClick={() => step(1)}><Plus size={14} aria-hidden="true" /></button>
      </div>
    </div>
  );
}
