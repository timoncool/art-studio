import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useEscapeLayer } from "../../../lib/escape";
import { pageZoom, UI_SCALE_EVENT } from "../../../lib/uiScale";
import type { Operation } from "./regionApi";
import type { Reason } from "./regionState";
import "./operationSelector.css";

const guided = ["edit", "add", "replace", "fill", "refine", "remove"] as const;
const local = ["fill", "refine", "replace", "remove"] as const;

export default function OperationSelector({ operation, grouped, reasonFor, select }: {
  operation: Operation;
  grouped: boolean;
  reasonFor: (candidate: Operation) => Reason | null;
  select: (candidate: Operation) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const choices: readonly Operation[] = grouped ? local : guided;
  const selected = grouped && !choices.includes(operation) ? "fill" : operation;
  const [at, highlight] = useState<Operation | null>(null);
  const [mount, setMount] = useState<Element | null>(null);
  const setAt = (candidate: Operation) => {
    setMount(trigger.current?.closest('[aria-modal="true"]') ?? document.body);
    highlight(candidate);
  };
  const active = at && choices.includes(at) ? at : selected;
  const open = at !== null;
  const key = (value: Operation) => grouped && value === "fill" ? "redraw" : value;
  const label = (value: Operation) => t(`canvasRegion.verb.${key(value)}`);
  const detail = (value: Operation) => t(`canvasRegion.outcome.${key(value)}`);
  // Selecting a preset is not a submission. Let the user pick Replace first.
  const disabled = (value: Operation) => {
    const reason = reasonFor(value);
    return reason === "needPrompt" ? null : reason;
  };
  const close = () => highlight(null);
  const choose = (value: Operation) => {
    if (disabled(value)) return;
    close();
    trigger.current?.focus({ preventScroll: true });
    select(value);
  };
  useEscapeLayer(close, open, false, trigger);

  useLayoutEffect(() => {
    const button = trigger.current;
    const menu = list.current;
    if (!open || !button || !menu) return;
    const position = () => {
      const zoom = pageZoom();
      const rect = button.getBoundingClientRect();
      const width = window.innerWidth / zoom;
      const height = window.innerHeight / zoom;
      const top = rect.top / zoom;
      const bottom = rect.bottom / zoom;
      const above = top > height - bottom;
      const space = (above ? top : height - bottom) - 14;
      menu.style.maxWidth = Math.max(1, width - 16) + "px";
      menu.style.maxHeight = Math.max(1, space) + "px";
      menu.style.left = Math.max(8, Math.min(rect.left / zoom, width - menu.offsetWidth - 8)) + "px";
      menu.style.top = (above ? Math.max(8, top - menu.offsetHeight - 6) : bottom + 6) + "px";
    };
    const outside = (e: Event) => {
      if (e.target instanceof Node && !button.contains(e.target) && !menu.contains(e.target)) close();
    };
    position();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(position);
    observer?.observe(button);
    observer?.observe(menu);
    window.addEventListener("resize", position);
    window.addEventListener(UI_SCALE_EVENT, position);
    document.addEventListener("scroll", position, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener(UI_SCALE_EVENT, position);
      document.removeEventListener("scroll", position, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    const menu = list.current;
    const option = menu?.querySelector<HTMLElement>("[data-active]");
    if (!menu || !option) return;
    if (option.offsetTop < menu.scrollTop) menu.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = option.offsetTop + option.offsetHeight - menu.clientHeight;
    }
  }, [active, open]);

  const keyboard = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey) return;
    const i = choices.indexOf(active);
    switch (event.key) {
      case "ArrowDown": setAt(open ? choices[Math.min(choices.length - 1, i + 1)] : selected); break;
      case "ArrowUp": setAt(open ? choices[Math.max(0, i - 1)] : selected); break;
      case "Home": setAt(choices[0]); break;
      case "End": setAt(choices[choices.length - 1]); break;
      case "Enter": case " ": if (open) choose(active); else setAt(selected); break;
      case "Tab": close(); return;
      case "Escape": if (open) close(); else return; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  return <>
    <button type="button" ref={trigger} role="combobox" className="region-operation"
      aria-label={t("canvasRegion.operation")} aria-expanded={open} aria-haspopup="listbox"
      aria-controls={open ? id : undefined} aria-activedescendant={open ? id + active : undefined}
      title={detail(selected)} onKeyDown={keyboard} onClick={() => open ? close() : setAt(selected)}>
      {label(selected)} <ChevronDown size={14} aria-hidden />
    </button>
    {open && mount && createPortal(
      <div ref={list} id={id} className="region-operation-list" data-region-ui role="listbox"
        aria-label={t("canvasRegion.operation")} onMouseDown={(e) => e.preventDefault()}>
        {choices.map((value) => {
          const reason = disabled(value);
          return <div key={value} id={id + value} role="option" aria-selected={selected === value}
            data-active={active === value || undefined} aria-disabled={!!reason} onClick={() => choose(value)}>
            <span>{label(value)} {selected === value && <Check size={14} aria-hidden />}</span>
            <small>{detail(value)}</small>
            {reason && <small className="region-operation-reason">{t(`canvasRegion.reason.${reason}`)}</small>}
          </div>;
        })}
      </div>, mount,
    )}
  </>;
}
