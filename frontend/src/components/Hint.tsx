import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { HelpCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useEscapeLayer } from "../lib/escape";

const WIDTH = 280;
const GAP = 6;

function useTip(text: string | null | undefined, keyboardOnlyFocus = false) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [intent, setIntent] = useState<"automatic" | "activated" | "dismissed">("automatic");
  const [place, setPlace] = useState<{ left: number; maxWidth: number; top?: number; bottom?: number } | null>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const id = useId();
  const hasText = Boolean(text);
  const preview = hasText && (hovered || focused);
  const open = hasText && (intent === "activated" || (intent === "automatic" && preview));
  const closedIntent = preview ? "dismissed" : "automatic";

  useEscapeLayer(() => setIntent(closedIntent), open && focused, false);

  useEffect(() => {
    if (!open || focused) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIntent(closedIntent);
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [open, focused, closedIntent]);

  useEffect(() => {
    if (intent !== "activated") return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchor.current?.contains(event.target)) setIntent(closedIntent);
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [intent, closedIntent]);

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const inset = Math.min(8, window.innerWidth / 4);
      const maxWidth = Math.min(WIDTH, window.innerWidth - 2 * inset);
      const measured = tipRef.current?.getBoundingClientRect().width ?? 0;
      const width = measured > 0 ? Math.min(measured, maxWidth) : maxWidth;
      const left = Math.min(Math.max(inset, r.left + (r.width - width) / 2), window.innerWidth - width - inset);
      setPlace(r.top > 140 ? { left, maxWidth, bottom: window.innerHeight - r.top + GAP } : { left, maxWidth, top: r.bottom + GAP });
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, text]);
  const visible = open && place !== null;
  const popup = createPortal(
    <span ref={tipRef} id={id} role={visible ? "tooltip" : undefined} hidden={!open}
      style={place ? { ...place, width: "max-content" } : { left: -9999, top: -9999, maxWidth: WIDTH, width: "max-content", visibility: "hidden" }}
      className="fixed z-[90] pointer-events-none box-border wrap-anywhere rounded-lg border border-[var(--color-border)] bg-[var(--color-overlay)] px-2.5 py-1.5 text-[12px] leading-snug text-[var(--color-text)] normal-case tracking-normal font-normal shadow-xl anim-pop">
      {text}
    </span>,
    document.body,
  );
  const events = {
    onMouseEnter: () => setHovered(true),
    onMouseLeave: () => {
      setHovered(false);
      if (!focused && intent === "dismissed") setIntent("automatic");
    },
    onPointerDown: keyboardOnlyFocus ? () => {
      setHovered(false);
      setFocused(false);
      setIntent("dismissed");
    } : undefined,
    onFocus: (event: FocusEvent<HTMLSpanElement>) => {
      if (keyboardOnlyFocus) {
        const target = event.target instanceof Element ? event.target : null;
        if (!target || !target.matches(":focus-visible")) return;
      }
      setFocused(true);
    },
    onBlur: (event: FocusEvent<HTMLSpanElement>) => {
      if (event.currentTarget.contains(event.relatedTarget)) return;
      setFocused(false);
      if (!hovered || intent === "activated" || intent === "dismissed") setIntent("automatic");
    },
  };
  const activate = () => setIntent((current) => current === "activated" ? closedIntent : "activated");
  return { open, activate, anchor, id, popup, events };
}

/** A faint «?» beside a label, a toggle or a list, which have no hover of their own: hover, focus or a tap opens what
 * the control does and how it works. */
export default function Hint({ text, label }: { text: string; label?: string }) {
  const { t } = useTranslation();
  const { open, activate, anchor, id, popup, events } = useTip(text, false);
  const name = t("a11y.fieldHelp");
  return (
    <>
      <span ref={anchor} tabIndex={0} role="button" aria-label={label ? `${name}: ${label}` : text} aria-describedby={label || open ? id : undefined} {...events}
        onClickCapture={(event) => { event.preventDefault(); event.stopPropagation(); activate(); }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) activate();
        }}
        className={`hint-mark cursor-help inline-flex align-middle rounded-full p-1.5 transition hover:opacity-100 hover:text-[var(--color-accent-2)] focus-visible:opacity-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--color-accent)] ${open ? "opacity-100 text-[var(--color-accent-2)]" : "opacity-40 text-[var(--color-muted)]"}`}>
        <HelpCircle size={12} aria-hidden="true" />
      </span>
      {popup}
    </>
  );
}

/** The same explanation on a button itself, without a «?»: it opens while the button is hovered or focused via keyboard. */
export function Tip({ text, children, className = "inline-flex" }: { text?: string | null; children: ReactNode; className?: string }) {
  const { open, anchor, id, popup, events } = useTip(text, true);
  return (
    <span ref={anchor} data-tip={text || undefined} aria-describedby={open ? id : undefined} {...events} className={className}>
      {children}
      {text ? popup : null}
    </span>
  );
}
