import { useEffect, useId, useState, type FocusEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { art, type WorkSummary } from "../../lib/art";
import { pageZoom } from "../../lib/uiScale";
import "./galleryPeek.css";

type Anchor = { work: WorkSummary; tile: HTMLElement };

export function useGalleryPeek() {
  const { i18n } = useTranslation();
  const id = useId();
  const [anchor, show] = useState<Anchor | null>(null);
  const hide = () => show(null);
  useEffect(() => {
    if (!anchor) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") show(null); };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [anchor]);
  const describedBy = (work: WorkSummary) => anchor?.work.id === work.id ? id : undefined;
  const events = (work: WorkSummary) => ({
    "aria-describedby": describedBy(work),
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType !== "touch") show({ work, tile: event.currentTarget });
    },
    onPointerLeave: hide,
    onPointerDownCapture: hide,
    onFocusCapture: (event: FocusEvent<HTMLElement>) => {
      if (event.target.matches(":focus-visible")) show({ work, tile: event.currentTarget });
    },
    onBlurCapture: hide,
  });
  if (!anchor?.tile.isConnected) return { events, hide, describedBy, preview: null };
  const { work, tile } = anchor;
  const rect = tile.getBoundingClientRect();
  const zoom = pageZoom();
  const vw = window.innerWidth / zoom;
  const vh = window.innerHeight / zoom;
  const width = Math.min(320, vw - 16);
  const height = Math.min(405, vh - 16);
  const right = rect.right / zoom + 12;
  const left = right + width + 8 <= vw ? right : Math.max(8, rect.left / zoom - width - 12);
  const top = Math.max(8, Math.min((rect.top + rect.height / 2) / zoom - height / 2, vh - height - 8));
  const date = new Date(work.created_at > 1e12 ? work.created_at : work.created_at * 1000);
  const preview = createPortal(
    <div className="gallery-peek" role="tooltip" id={id} style={{ left, top, width, maxHeight: height }}>
      <img src={art.thumbUrl(work.id, 384)} alt="" />
      <div>{work.width.toLocaleString(i18n.language)} × {work.height.toLocaleString(i18n.language)}
        {work.created_at > 0 && <time dateTime={date.toISOString()}>{date.toLocaleString(i18n.language, { dateStyle: "short", timeStyle: "short" })}</time>}
      </div>
      <p>{work.prompt}</p>
    </div>, document.body,
  );
  return { events, hide, describedBy, preview };
}
