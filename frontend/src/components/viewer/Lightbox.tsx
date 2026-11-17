import { useCallback, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Check, ChevronLeft, ChevronRight, Copy, Download, Maximize, Minimize, PanelRight, X, ZoomIn, ZoomOut } from "lucide-react";
import { TransformComponent, TransformWrapper, type ReactZoomPanPinchContentRef } from "react-zoom-pan-pinch";
import { art } from "../../lib/art";
import { useEscapeLayer } from "../../lib/escape";
import { typingIn } from "../../lib/shortcuts";
import {
  centerOn, clampPan, factRows, fitScale, keyAction, MAX_ZOOM, neighbours, nextZoom, ROOM, toggleTarget, wheelZoom, zoomAround,
  type FactKey, type LightboxItem,
} from "./lightboxLogic";
import "./lightbox.css";

type PictureApi = { zoomIn: () => void; zoomOut: () => void; fit: () => void; actual: () => void; toggle: () => void };
type Box = { w: number; h: number };

const LABELS = {
  model: "library.model", size: "library.size", steps: "create.steps", seed: "library.seed",
  guidance: "viewer.guidance", sampler: "viewer.sampler", scheduler: "viewer.scheduler", made: "library.made",
} as const satisfies Record<FactKey, string>;

const fileOf = (item: LightboxItem) => item.remote?.file ?? art.fileUrl(item.id);
const thumbOf = (item: LightboxItem) => item.remote?.thumb ?? art.thumbUrl(item.id, 192);

const WIDE_WINDOW = 1100;
const LINE_PIXELS = 33;
const PAGE_PIXELS = 800;

function Picture({ item, setScale, ref }: { item: LightboxItem; setScale: (scale: number) => void; ref: Ref<PictureApi> }) {
  const { t } = useTranslation();
  const area = useRef<HTMLDivElement>(null);
  const zoom = useRef<ReactZoomPanPinchContentRef>(null);
  const [room, setRoom] = useState<Box | null>(null);
  const [natural, setNatural] = useState<Box | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const dims = natural ?? (item.width > 0 && item.height > 0 ? { w: item.width, h: item.height } : null);
  const fit = dims && room ? fitScale(dims.w, dims.h, room.w, room.h, ROOM) : 1;
  const startX = dims && room ? clampPan(0, dims.w * fit, room.w, ROOM.left, ROOM.right) : 0;
  const startY = dims && room ? clampPan(0, dims.h * fit, room.h, ROOM.top, ROOM.bottom) : 0;
  const live = useRef({ dims, room, fit });
  const lastFit = useRef(fit);
  useLayoutEffect(() => {
    live.current = { dims, room, fit };
  });

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setRoom({ w: el.clientWidth, h: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const view = () => {
    const api = zoom.current;
    const { dims: d, room: r, fit: f } = live.current;
    if (!api || !d || !r) return null;
    const { scale, positionX, positionY } = api.instance.state;
    return { api, d, r, f, scale, positionX, positionY };
  };
  const zoomTo = (to: number, cx: number, cy: number, ms: number) => {
    const v = view();
    if (!v) return;
    void v.api.setTransform(
      zoomAround(v.positionX, cx, v.scale, to, v.d.w, v.r.w, ROOM.left, ROOM.right),
      zoomAround(v.positionY, cy, v.scale, to, v.d.h, v.r.h, ROOM.top, ROOM.bottom),
      to,
      ms,
    );
  };
  const step = (direction: 1 | -1) => {
    const v = view();
    if (v) zoomTo(nextZoom(v.scale, direction, v.f), v.r.w / 2, v.r.h / 2, 0);
  };
  const toFit = (ms: number) => {
    const v = view();
    if (v) void v.api.setTransform(clampPan(0, v.d.w * v.f, v.r.w, ROOM.left, ROOM.right), clampPan(0, v.d.h * v.f, v.r.h, ROOM.top, ROOM.bottom), v.f, ms);
  };
  const toActual = (cx?: number, cy?: number) => {
    const v = view();
    if (!v) return;
    const x = (cx ?? v.r.w / 2) - v.positionX;
    const y = (cy ?? v.r.h / 2) - v.positionY;
    void v.api.setTransform(
      centerOn(x / v.scale, 1, v.d.w, v.r.w, ROOM.left, ROOM.right),
      centerOn(y / v.scale, 1, v.d.h, v.r.h, ROOM.top, ROOM.bottom),
      1,
      150,
    );
  };
  const toggle = (cx?: number, cy?: number) => {
    const v = view();
    if (!v) return;
    if (toggleTarget(v.scale, v.f) === "fit") toFit(150);
    else toActual(cx, cy);
  };
  useImperativeHandle(ref, () => ({ zoomIn: () => step(1), zoomOut: () => step(-1), fit: () => toFit(150), actual: () => toActual(), toggle: () => toggle() }));

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      const v = view();
      if (!v) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? LINE_PIXELS : event.deltaMode === 2 ? PAGE_PIXELS : 1;
      const rect = el.getBoundingClientRect();
      zoomTo(wheelZoom(v.scale, event.deltaY * unit, event.ctrlKey, v.f), event.clientX - rect.left, event.clientY - rect.top, 0);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });

  const refit = useEffectEvent((previous: number) => {
    const v = view();
    if (v && (v.scale <= previous * 1.001 || v.scale < fit)) toFit(0);
  });
  useEffect(() => {
    const previous = lastFit.current;
    lastFit.current = fit;
    if (previous !== fit) refit(previous);
  }, [fit]);

  const arrived = useCallback((img: HTMLImageElement) => {
    setLoaded(true);
    setNatural((was) => (was && was.w === img.naturalWidth && was.h === img.naturalHeight ? was : { w: img.naturalWidth, h: img.naturalHeight }));
  }, []);
  const listen = useCallback((img: HTMLImageElement | null) => {
    if (img && img.complete && img.naturalWidth > 0) arrived(img);
  }, [arrived]);

  const onTransform = (scale: number) => {
    setScale(Math.round(scale * 1000) / 1000);
    setZoomed(scale > fit * 1.001);
  };

  return (
    <div
      ref={area}
      className={`lx-area${zoomed ? " zoomed" : ""}`}
      onDoubleClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        toggle(event.clientX - rect.left, event.clientY - rect.top);
      }}
    >
      {dims && room ? (
        <TransformWrapper
          ref={zoom}
          initialScale={fit}
          initialPositionX={startX}
          initialPositionY={startY}
          minScale={fit}
          maxScale={MAX_ZOOM}
          limitToBounds
          centerZoomedOut
          wheel={{ disabled: true }}
          doubleClick={{ disabled: true }}
          panning={{ disabled: !zoomed, velocityDisabled: true }}
          velocityAnimation={{ disabled: true }}
          zoomAnimation={{ size: 0 }}
          onInit={(api) => onTransform(api.state.scale)}
          onTransform={(_api, state) => onTransform(state.scale)}
        >
          <TransformComponent wrapperStyle={{ width: "100%", height: "100%" }} contentStyle={{ width: dims.w, height: dims.h, position: "relative" }}>
            {!loaded && <img className="lx-thumb" src={thumbOf(item)} referrerPolicy="no-referrer" alt="" draggable={false} />}
            <img
              ref={listen}
              className={`lx-full${loaded ? " loaded" : ""}`}
              src={fileOf(item)} referrerPolicy="no-referrer"
              alt={item.prompt}
              draggable={false}
              onLoad={(event) => arrived(event.currentTarget)}
              onError={() => setFailed(true)}
            />
          </TransformComponent>
        </TransformWrapper>
      ) : (
        <img ref={listen} className="lx-probe" src={fileOf(item)} referrerPolicy="no-referrer" alt="" onLoad={(event) => arrived(event.currentTarget)} onError={() => setFailed(true)} />
      )}
      {failed && <p className="lx-failed">{t("viewer.failed")}</p>}
    </div>
  );
}

function Filmstrip({ items, current, onPick }: { items: LightboxItem[]; current: string; onPick: (id: string) => void }) {
  const { t } = useTranslation();
  const on = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    on.current?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [current]);
  return (
    <div className="lx-strip" onWheel={(event) => { event.currentTarget.scrollLeft += event.deltaY; }}>
      {items.map((one, number) => {
        const here = one.id === current;
        const label = t("viewer.goTo", { n: number + 1, total: items.length });
        return (
          <button
            key={one.id}
            ref={here ? on : undefined}
            type="button"
            className={`lx-film${here ? " on" : ""}`}
            title={label}
            aria-label={label}
            aria-current={here ? "true" : undefined}
            onClick={() => onPick(one.id)}
          >
            <img src={thumbOf(one)} referrerPolicy="no-referrer" alt="" style={one.width > 0 && one.height > 0 ? { aspectRatio: `${one.width} / ${one.height}` } : undefined} draggable={false} />
          </button>
        );
      })}
    </div>
  );
}

function Panel({ item, actions }: { item: LightboxItem; actions?: (item: LightboxItem) => ReactNode }) {
  const { t, i18n } = useTranslation();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const format = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  const rows = factRows(item, (seconds) => format.format(new Date(seconds * 1000)));
  const copy = () => {
    navigator.clipboard.writeText(item.prompt).then(() => setCopied(true)).catch((error: unknown) => console.warn("[lightbox] copy:", error));
  };
  const extra = actions?.(item);
  return (
    <aside className="lx-panel" aria-label={t("viewer.parameters")}>
      {item.prompt && (
        <section className="lx-section">
          <div className="lx-head">
            <span className="lx-label">{t("viewer.prompt")}</span>
            <button type="button" className="lx-mini" title={t("agent.copy")} aria-label={t("agent.copy")} onClick={copy}>
              {copied ? <Check size={15} /> : <Copy size={15} />}
            </button>
            <span className="lx-sr" role="status">{copied ? t("agent.copied") : ""}</span>
          </div>
          <p className="lx-prompt">{item.prompt}</p>
        </section>
      )}
      {rows.length > 0 && (
        <dl className="lx-facts">
          {rows.map((row) => (
            <div key={row.key} className="lx-fact">
              <dt>{t(LABELS[row.key])}</dt>
              <dd className={row.key === "model" || row.key === "made" ? undefined : "mono"}>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {extra && <div className="lx-actions">{extra}</div>}
    </aside>
  );
}

export type LightboxProps = {
  items: LightboxItem[];
  currentId: string;
  onChange: (id: string) => void;
  onClose: () => void;
  /** What the place that opened the viewer offers for the picture, shown at the foot of the parameters panel. */
  actions?: (item: LightboxItem) => ReactNode;
};

export default function Lightbox({ items, currentId, onChange, onClose, actions }: LightboxProps) {
  const { t } = useTranslation();
  const index = items.findIndex((one) => one.id === currentId);
  const item = index >= 0 ? items[index] : undefined;
  const missing = item === undefined;
  const root = useRef<HTMLDivElement>(null);
  const picture = useRef<PictureApi>(null);
  const [panel, setPanel] = useState(() => window.innerWidth >= WIDE_WINDOW);
  const [full, setFull] = useState(false);
  const [scale, setScale] = useState(1);
  const { prev, next } = neighbours(index, items.length);

  const toggleFull = useCallback(() => {
    const el = root.current;
    if (!el) return;
    const done = document.fullscreenElement === el ? document.exitFullscreen() : el.requestFullscreen();
    done.catch((error: unknown) => console.warn("[lightbox] fullscreen:", error));
  }, []);
  useEscapeLayer(() => {
    if (document.fullscreenElement === root.current) toggleFull();
    else onClose();
  });

  useEffect(() => {
    if (missing) onClose();
  }, [missing, onClose]);

  useEffect(() => {
    const before = document.activeElement;
    root.current?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);

  useEffect(() => {
    const sync = () => setFull(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  const go = (to: number | null) => {
    if (to !== null) onChange(items[to].id);
  };
  const onKey = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useLayoutEffect(() => {
    onKey.current = (event) => {
      if (event.defaultPrevented || typingIn(event.target)) return;
      const action = keyAction(event);
      if (!action) return;
      event.preventDefault();
      switch (action) {
        case "prev": go(prev); break;
        case "next": go(next); break;
        case "zoomIn": picture.current?.zoomIn(); break;
        case "zoomOut": picture.current?.zoomOut(); break;
        case "fit": picture.current?.fit(); break;
        case "actual": picture.current?.actual(); break;
        case "fullscreen": toggleFull(); break;
        case "panel": setPanel((shown) => !shown); break;
      }
    };
  });
  useEffect(() => {
    const handler = (event: KeyboardEvent) => onKey.current(event);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  if (!item) return null;
  return createPortal(
    <div ref={root} className={`lx-overlay${panel ? " with-panel" : ""}`} role="dialog" aria-modal="true" aria-label={item.prompt || t("viewer.title")} tabIndex={-1}>
      <div className="lx-column">
        <div className="lx-stage">
          <Picture key={item.id} item={item} setScale={setScale} ref={picture} />
          <div className="lx-toolbar">
            {!item.remote && <a className="lx-btn" href={art.fileUrl(item.id)} download={`${item.id}.png`} title={t("viewer.download")} aria-label={t("viewer.download")}><Download size={18} /></a>}
            <button type="button" className="lx-btn" title={t("viewer.zoomOut")} aria-label={t("viewer.zoomOut")} onClick={() => picture.current?.zoomOut()}><ZoomOut size={18} /></button>
            <button type="button" className="lx-btn lx-pct" title={t("viewer.toggleZoom")} aria-label={t("viewer.toggleZoom")} onClick={() => picture.current?.toggle()}>{`${Math.round(scale * 100)}%`}</button>
            <button type="button" className="lx-btn" title={t("viewer.zoomIn")} aria-label={t("viewer.zoomIn")} onClick={() => picture.current?.zoomIn()}><ZoomIn size={18} /></button>
            <button type="button" className="lx-btn" title={t("viewer.parameters")} aria-label={t("viewer.parameters")} aria-pressed={panel} onClick={() => setPanel((shown) => !shown)}><PanelRight size={18} /></button>
            <button type="button" className="lx-btn" title={full ? t("viewer.exitFullscreen") : t("viewer.fullscreen")} aria-label={full ? t("viewer.exitFullscreen") : t("viewer.fullscreen")} aria-pressed={full} onClick={toggleFull}>{full ? <Minimize size={18} /> : <Maximize size={18} />}</button>
            <button type="button" className="lx-btn" title={t("a11y.close")} aria-label={t("a11y.close")} onClick={onClose}><X size={18} /></button>
          </div>
          {prev !== null && <button type="button" className="lx-nav lx-prev" title={t("viewer.previous")} aria-label={t("viewer.previous")} onClick={() => go(prev)}><ChevronLeft size={26} /></button>}
          {next !== null && <button type="button" className="lx-nav lx-next" title={t("viewer.next")} aria-label={t("viewer.next")} onClick={() => go(next)}><ChevronRight size={26} /></button>}
        </div>
        {items.length > 1 && <Filmstrip items={items} current={item.id} onPick={onChange} />}
      </div>
      {panel && <Panel key={item.id} item={item} actions={actions} />}
    </div>,
    document.body,
  );
}
