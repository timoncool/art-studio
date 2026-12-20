import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronUp } from "lucide-react";
import { useEscapeLayer } from "../../lib/escape";
import type { CompareOption } from "./Compare";
import { COMPARE_SIDES } from "./viewerLogic";

function Thumb({ option }: { option: CompareOption }) {
  return <img data-blurred={option.blurred || undefined} src={option.thumb} alt="" loading="lazy" draggable={false} referrerPolicy="no-referrer" />;
}

export default function PairPicker({ options, value, onPick }: {
  options: CompareOption[]; value?: string; onPick: (id: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const selected = options.find(one => one.id === value);
  const shown = open && !!selected;
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  useEscapeLayer(close, shown, false, grid);
  useLayoutEffect(() => {
    if (!shown) return;
    grid.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
  }, [shown, value]);
  useEffect(() => {
    if (!shown) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !grid.current?.contains(event.target) && !trigger.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
    };
  }, [shown]);
  if (!selected) return null;

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
    const here = buttons.indexOf(event.target as HTMLButtonElement);
    if (here < 0) return;
    const columns = getComputedStyle(event.currentTarget).gridTemplateColumns.split(" ").length;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = here - 1; break;
      case "ArrowRight": next = here + 1; break;
      case "ArrowUp": next = here - columns; break;
      case "ArrowDown": next = here + columns; break;
      case "Home": next = 0; break;
      case "End": next = buttons.length - 1; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    buttons[Math.min(buttons.length - 1, Math.max(0, next))]?.focus();
  };
  const label = t("viewer.compare.pickB");
  return <>
    <button type="button" ref={trigger} value={selected.id} className="lx-pair-trigger" aria-expanded={shown}
      aria-controls={shown ? id : undefined} aria-label={label + ": " + selected.label} title={label + ": " + selected.label}
      onClick={() => setOpen(!shown)} onKeyDown={event => {
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          setOpen(true);
        }
      }}>
      <strong>{COMPARE_SIDES.secondary}</strong><Thumb option={selected} /><ChevronUp size={15} aria-hidden />
    </button>
    {shown && <div ref={grid} id={id} role="group" aria-label={label} className="lx-pair-grid" onKeyDown={move}>
      {options.map(one => <button key={one.id} value={one.id} type="button"
        aria-label={one.label} title={one.label} aria-pressed={one.id === value} tabIndex={one.id === value ? 0 : -1}
        onClick={() => { onPick(one.id); close(); }}>
        <Thumb option={one} />{one.id === value && <span>{COMPARE_SIDES.secondary}</span>}
      </button>)}
    </div>}
  </>;
}
