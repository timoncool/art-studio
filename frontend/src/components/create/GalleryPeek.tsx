import { useEffect, useId, useCallback, useState, type FocusEvent, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { art, type WorkSummary } from "../../lib/art";
import { interceptEscape, LAYER_OPENED } from "../../lib/escape";
import { modalOpen } from "../../lib/modal";
import { pageZoom } from "../../lib/uiScale";
import "./galleryPeek.css";

type Anchor = { work: WorkSummary; tile: HTMLElement };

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

export function useGalleryPeek(selecting = false) {
  const { i18n } = useTranslation();
  const id = useId();
  const [anchor, show] = useState<Anchor | null>(null);
  const hide = () => show(null);
  // A virtualized tile may unmount without pointerleave or blur.
  const trackTile = useCallback((tile: HTMLElement | null) => {
    if (!tile) return;
    return () => show(current => current?.tile === tile ? null : current);
  }, []);
  useEffect(() => {
    if (!anchor) return;
    const stopEscape = interceptEscape(() => {
      if (modalOpen() || !anchor.tile.isConnected || !peekBounds(anchor.tile)) return false;
      show(null);
      return true;
    });
    window.addEventListener(LAYER_OPENED, hide);
    window.addEventListener("blur", hide);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      stopEscape();
      window.removeEventListener(LAYER_OPENED, hide);
      window.removeEventListener("blur", hide);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [anchor]);
  const bounds = anchor?.tile.isConnected ? peekBounds(anchor.tile) : null;
  const describedBy = (work: WorkSummary) => bounds && anchor?.work.id === work.id ? id : undefined;
  const events = (work: WorkSummary) => ({
    ref: anchor?.work.id === work.id ? trackTile : undefined,
    "aria-describedby": describedBy(work),
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType !== "touch" && !modalOpen()) show({ work, tile: event.currentTarget });
    },
    onPointerLeave: hide,
    onPointerCancelCapture: hide,
    onClickCapture: hide,
    onPointerDownCapture: hide,
    onFocusCapture: (event: FocusEvent<HTMLElement>) => {
      // Keyboard range selection keeps Escape for the selection; pointer hover still works.
      if (!selecting && event.target.matches(":focus-visible") && !modalOpen()) show({ work, tile: event.currentTarget });
    },
    onKeyDownCapture: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === " " || event.shiftKey || event.ctrlKey || event.metaKey) hide();
    },
    onBlurCapture: hide,
  });
  if (!anchor || !bounds) return { events, hide, describedBy, preview: null };
  const { work } = anchor;
  const date = new Date(work.created_at > 1e12 ? work.created_at : work.created_at * 1000);
  const preview = createPortal(
    <div className="gallery-peek" role="tooltip" id={id} style={bounds}>
      <img src={art.thumbUrl(work.id, 384)} alt="" />
      <div>{work.width.toLocaleString(i18n.language)} × {work.height.toLocaleString(i18n.language)}
        {work.created_at > 0 && <time dateTime={date.toISOString()}>{date.toLocaleString(i18n.language, { dateStyle: "short", timeStyle: "short" })}</time>}
      </div>
      <p>{work.prompt}</p>
    </div>, document.body,
  );
  return { events, hide, describedBy, preview };
}
