import { useEffect, useId, useCallback, useRef, useLayoutEffect, useState, type FocusEvent, type KeyboardEvent, type PointerEvent } from "react";
import PromptCard from "./GalleryPromptCard";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { art, type WorkSummary } from "../../lib/art";
import { interceptEscape, LAYER_OPENED } from "../../lib/escape";
import { modalOpen } from "../../lib/modal";
import { pageZoom } from "../../lib/uiScale";
import "./galleryPeek.css";

const PREVIEW_KEY = "F2";

type Anchor = { work: WorkSummary; tile: HTMLElement; keyboard?: boolean };

function peekBounds(tile: HTMLElement) {
  const rect = tile.getBoundingClientRect();
  const zoom = pageZoom();
  const vw = window.innerWidth / zoom;
  const vh = window.innerHeight / zoom;
  const right = rect.right / zoom + 12;
  const roomRight = vw - right - 8;
  const roomLeft = rect.left / zoom - 20;
  const beside = Math.max(roomLeft, roomRight) >= 190;
  const above = rect.top / zoom - 20;
  const below = vh - rect.bottom / zoom - 20;
  const width = Math.min(320, beside ? Math.max(roomLeft, roomRight) : vw - 16);
  const height = Math.min(405, beside ? vh - 16 : Math.max(above, below));
  if (width < 100 || height < 100) return null;
  const left = beside
    ? roomRight >= width ? right : rect.left / zoom - width - 12
    : Math.max(8, Math.min((rect.left + rect.width / 2) / zoom - width / 2, vw - width - 8));
  const top = beside
    ? Math.max(8, Math.min((rect.top + rect.height / 2) / zoom - height / 2, vh - height - 8))
    : below >= height ? rect.bottom / zoom + 12 : rect.top / zoom - height - 12;
  return { left, top, width, maxHeight: height };
}

// The gap between the card and the tile may itself contain part of the
// neighbouring tile. Client coordinates and both DOMRects include page zoom.
function crossingGap(tile: HTMLElement, card: HTMLElement, x: number, y: number) {
  const a = tile.getBoundingClientRect();
  const b = card.getBoundingClientRect();
  const between = (v: number, lo: number, hi: number) => lo <= v && v <= hi;
  if (a.right <= b.left || b.right <= a.left) {
    return (between(x, a.right, b.left) || between(x, b.right, a.left))
      && between(y, Math.min(a.top, b.top), Math.max(a.bottom, b.bottom));
  }
  return (between(y, a.bottom, b.top) || between(y, b.bottom, a.top))
    && between(x, Math.min(a.left, b.left), Math.max(a.right, b.right));
}

export function useGalleryPeek(selecting = false, onView?: (work: WorkSummary) => void) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [anchor, show] = useState<Anchor | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number | null>(null);
  const returning = useRef(false);
  const cancel = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const hide = useCallback(() => { cancel(); show(null); }, [cancel]);
  const restore = useCallback(() => {
    returning.current = true;
    anchor?.tile.querySelector<HTMLElement>(".cr-tile-image")?.focus({ preventScroll: true });
    returning.current = false;
    hide();
  }, [anchor, hide]);
  const leave = () => {
    cancel();
    if (!onView) return hide();
    // Cross the 12px gutter without changing the active card. A late leave
    // never closes the next tile, even when the mosaic recycles the old node.
    timer.current = window.setTimeout(() => {
      timer.current = null;
      if (!panel.current?.querySelector(":focus-visible")) show(current => current === anchor ? null : current);
    }, 300);
  };
  const open = (work: WorkSummary, tile: HTMLElement, keyboard = false) => {
    if (modalOpen() || returning.current) return;
    cancel();
    show({ work, tile, keyboard });
  };
  const trackTile = useCallback((tile: HTMLElement | null) => {
    if (!tile) return;
    return () => show(current => current?.tile === tile ? null : current);
  }, []);
  useLayoutEffect(() => {
    if (anchor?.keyboard) panel.current?.querySelector<HTMLElement>("p")?.focus({ preventScroll: true });
  }, [anchor]);
  useEffect(() => {
    if (!anchor) return;
    const stopEscape = interceptEscape(() => {
      if (modalOpen() || !anchor.tile.isConnected || !peekBounds(anchor.tile)) return false;
      if (panel.current?.contains(document.activeElement)) restore();
      else hide();
      return true;
    });
    const outside = (event: Event) => {
      if (event.target instanceof Node && panel.current?.contains(event.target)) return;
      hide();
    };
    window.addEventListener(LAYER_OPENED, hide);
    window.addEventListener("blur", hide);
    window.addEventListener("scroll", outside, true);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", hide);
    return () => {
      cancel();
      stopEscape();
      window.removeEventListener(LAYER_OPENED, hide);
      window.removeEventListener("blur", hide);
      window.removeEventListener("scroll", outside, true);
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", hide);
    };
  }, [anchor, hide, cancel, restore]);
  const bounds = anchor?.tile.isConnected ? peekBounds(anchor.tile) : null;
  const describedBy = (work: WorkSummary) => bounds && anchor?.work.id === work.id ? id : undefined;
  const events = (work: WorkSummary) => ({
    ref: anchor?.work.id === work.id ? trackTile : undefined,
    "aria-describedby": describedBy(work),
    "data-peek-work": onView ? work.id : undefined,
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === "touch") return;
      const tile = event.currentTarget;
      const card = panel.current;
      if (!onView || !anchor || !card) return open(work, tile);
      cancel();
      if (anchor.tile === tile || (anchor.keyboard && card.contains(document.activeElement))) return;
      // Switch only on dwell. Entering the card cancels the pending switch,
      // while F2 and keyboard focus always bypass the hover delay.
      const delay = crossingGap(anchor.tile, card, event.clientX, event.clientY) ? 300 : 120;
      timer.current = window.setTimeout(() => {
        timer.current = null;
        if (!tile.isConnected || tile.dataset.peekWork !== work.id) return hide();
        open(work, tile);
      }, delay);
    },
    onPointerLeave: leave,
    onPointerCancelCapture: hide,
    onClickCapture: hide,
    onPointerDownCapture: hide,
    onFocusCapture: (event: FocusEvent<HTMLElement>) => {
      if (!selecting && event.target.matches(":focus-visible")) open(work, event.currentTarget);
    },
    onKeyDownCapture: (event: KeyboardEvent<HTMLElement>) => {
      if (onView && event.key === PREVIEW_KEY && !event.repeat && !modalOpen()) {
        event.preventDefault();
        event.stopPropagation();
        open(work, event.currentTarget, true);
      } else if (event.key === " " || event.shiftKey || event.ctrlKey || event.metaKey) hide();
    },
    onBlurCapture: (event: FocusEvent<HTMLElement>) => {
      if (!panel.current?.contains(event.relatedTarget)) hide();
    },
  });
  if (!anchor || !bounds) return { events, hide, describedBy, preview: null };
  const { work } = anchor;
  const date = new Date(work.created_at > 1e12 ? work.created_at : work.created_at * 1000);
  const preview = createPortal(
    <div ref={panel} className="gallery-peek" role={onView ? "group" : "tooltip"} id={id} style={bounds}
      aria-label={onView ? t("create.quickPreview") : undefined}
      onPointerEnter={cancel} onPointerLeave={leave} onPointerCancel={hide}
      onFocusCapture={cancel} onBlurCapture={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) hide();
      }}
      onKeyDown={event => {
        if (event.key === "Tab") {
          const controls = event.currentTarget.querySelectorAll("p,button:not([disabled])");
          if (event.target === controls[event.shiftKey ? 0 : controls.length - 1]) {
            event.preventDefault();
            restore();
          }
        }
        event.stopPropagation();
      }}>
      <img src={art.thumbUrl(work.id, 384)} alt="" />
      <div>{work.width.toLocaleString(i18n.language)} × {work.height.toLocaleString(i18n.language)}
        {work.created_at > 0 && <time dateTime={date.toISOString()}>{date.toLocaleString(i18n.language, { dateStyle: "short", timeStyle: "short" })}</time>}
      </div>
      {onView ? <PromptCard shortcut={PREVIEW_KEY} key={work.id} work={work} view={() => { restore(); onView(work); }} /> : <p>{work.prompt}</p>}
    </div>, document.body,
  );
  return { events, hide, describedBy, preview };
}
