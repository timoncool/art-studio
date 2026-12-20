import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Columns2, Contrast, Pause, Play, SplitSquareHorizontal, X } from "lucide-react";
import { compareFileOf, fitScale, ROOM, type CompareItem, type LightboxItem, type PreviewItem } from "./lightboxLogic";
import { COMPARE_MODES, differenceOf, DIFFERENCE_GAIN, dividerAt, FLICKER_MS, moveDivider, reasonOf, sameShape, ViewerError, type CompareMode } from "./viewerLogic";
import PairPicker from "./PairPicker";
import "./lightbox.css";

const MAX_SIDE = 2048;
const BAR_ROOM = 72;
const ICONS = { curtain: SplitSquareHorizontal, flicker: Columns2, difference: Contrast } as const;
const SHAPE = "viewer.compare.differentShape";

type Box = { w: number; h: number };
export type CompareOption = { id: string; label: string; thumb?: string; blurred?: boolean; unavailable?: boolean };

async function bitmapOf(url: string, signal: AbortSignal, width: number | undefined, height: number | undefined): Promise<ImageBitmap> {
  const answer = await fetch(url, { signal, cache: width === undefined ? "default" : "no-store" });
  if (!answer.ok) throw new ViewerError("viewer.error.http", { status: answer.status });
  const bitmap = await createImageBitmap(await answer.blob());
  if (width !== undefined && (bitmap.width !== width || bitmap.height !== height)) {
    bitmap.close();
    throw new ViewerError("viewer.compare.pictureFailed");
  }
  return bitmap;
}

function pixelsOf(bitmap: ImageBitmap, w: number, h: number): Uint8ClampedArray {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new ViewerError("viewer.error.noCanvas");
  context.drawImage(bitmap, 0, 0, w, h);
  return context.getImageData(0, 0, w, h).data;
}

type Outcome = { key: string; changed: number; total: number } | { key: string; failed: string };

function Difference({ base, other, box, onBroken }: Pair) {
  const { t } = useTranslation();
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = "jobId" in base;
  const baseUrl = compareFileOf(base);
  const otherUrl = compareFileOf(other);
  const baseWidth = live ? base.width : undefined;
  const baseHeight = live ? base.height : undefined;
  const otherWidth = live ? other.width : undefined;
  const otherHeight = live ? other.height : undefined;
  const key = JSON.stringify([base.id, baseUrl, other.id, otherUrl]);
  const remote = ("remote" in base && !!base.remote) || ("remote" in other && !!other.remote);
  const [done, setDone] = useState<Outcome | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    Promise.allSettled([
      bitmapOf(baseUrl, controller.signal, baseWidth, baseHeight),
      bitmapOf(otherUrl, controller.signal, otherWidth, otherHeight),
    ])
      .then(([first, second]) => {
        try {
          if (controller.signal.aborted) return;
          if (first.status === "rejected" || second.status === "rejected") {
            if (live) {
              if (first.status === "rejected") onBroken("base");
              if (second.status === "rejected") onBroken("other");
              return;
            }
            if (first.status === "rejected") throw first.reason;
            if (second.status === "rejected") throw second.reason;
          }
          const a = first.value;
          const b = second.value;
          if (!sameShape(a.width, a.height, b.width, b.height)) {
            throw new ViewerError(SHAPE, { a: `${a.width} × ${a.height}`, b: `${b.width} × ${b.height}` });
          }
          const shrink = Math.min(1, MAX_SIDE / Math.max(a.width, a.height));
          const w = Math.max(1, Math.round(a.width * shrink));
          const h = Math.max(1, Math.round(a.height * shrink));
          const { data, changed } = differenceOf(pixelsOf(a, w, h), pixelsOf(b, w, h), DIFFERENCE_GAIN);
          if (!canvas.current) return;
          canvas.current.width = w;
          canvas.current.height = h;
          canvas.current.getContext("2d")?.putImageData(new ImageData(data, w, h), 0, 0);
          setDone({ key, changed, total: w * h });
        } finally {
          if (first.status === "fulfilled") first.value.close();
          if (second.status === "fulfilled") second.value.close();
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const reason = reasonOf(error instanceof TypeError && remote ? new ViewerError("viewer.error.crossOrigin") : error, t);
        setDone({ key, failed: error instanceof ViewerError && error.key === SHAPE ? reason : t("viewer.compare.failed", { reason }) });
      });
    return () => controller.abort();
  }, [baseUrl, otherUrl, baseWidth, baseHeight, otherWidth, otherHeight, key, live, onBroken, remote, t]);
  const state = done && done.key === key ? done : null;
  const failed = state && "failed" in state;
  return (
    <>
      <canvas ref={canvas} className="lx-diff" style={{ width: box.w, height: box.h, visibility: failed ? "hidden" : "visible" }} aria-label={t("viewer.compare.differenceImage")} />
      {!state && <p className="lx-cmp-note">{t("viewer.compare.working")}</p>}
      {state && "failed" in state && <p className="lx-cmp-note bad" role="alert">{state.failed}</p>}
      {state && "changed" in state && (
        <p className="lx-cmp-note" role="status">
          {state.changed === 0 ? t("viewer.compare.identical") : t("viewer.compare.changed", { percent: ((state.changed / state.total) * 100).toFixed(1) })}
        </p>
      )}
    </>
  );
}

type Which = "base" | "other";
type Pair = { base: CompareItem; other: CompareItem; box: Box; onBroken: (which: Which) => void };

function checkPreviewSize(item: CompareItem, image: HTMLImageElement, onBroken: () => void) {
  if ("jobId" in item && (image.naturalWidth !== item.width || image.naturalHeight !== item.height)) onBroken();
}

function Curtain({ base, other, box, onBroken }: Pair) {
  const { t } = useTranslation();
  const [position, setPosition] = useState(50);
  const frame = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const move = (event: PointerEvent) => {
    const rect = frame.current?.getBoundingClientRect();
    if (rect) setPosition(dividerAt(event.clientX, rect.left, rect.width));
  };
  const onKey = (event: KeyboardEvent) => {
    const to = moveDivider(position, event.key);
    if (to === null) return;
    event.preventDefault();
    setPosition(to);
  };
  return (
    <div ref={frame} className="lx-cmp-frame" style={{ width: box.w, height: box.h }}>
      <img src={compareFileOf(base)} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => onBroken("base")} onLoad={(event) => checkPreviewSize(base, event.currentTarget, () => onBroken("base"))} />
      <img src={compareFileOf(other)} alt="" draggable={false} referrerPolicy="no-referrer" style={{ clipPath: `inset(0 0 0 ${position}%)` }} onError={() => onBroken("other")} onLoad={(event) => checkPreviewSize(other, event.currentTarget, () => onBroken("other"))} />
      <div
        className="lx-handle"
        style={{ left: `${position}%` }}
        role="slider"
        tabIndex={0}
        aria-label={t("viewer.compare.handle")}
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(position)}
        onKeyDown={onKey}
        onPointerDown={(event) => { dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId); move(event); }}
        onPointerMove={(event) => { if (dragging.current) move(event); }}
        onPointerUp={() => { dragging.current = false; }}
        onPointerCancel={() => { dragging.current = false; }}
      >
        <span className="lx-handle-grip" aria-hidden="true" />
      </div>
    </div>
  );
}

function Flicker({ base, other, box, onBroken }: Pair) {
  const { t } = useTranslation();
  const [second, setSecond] = useState(false);
  const [paused, setPaused] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => setSecond((shown) => !shown), FLICKER_MS);
    return () => window.clearInterval(timer);
  }, [paused]);
  const label = paused ? t("viewer.compare.resume") : t("viewer.compare.pause");
  return (
    <div className="lx-cmp-frame" style={{ width: box.w, height: box.h }}>
      <img src={compareFileOf(base)} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => onBroken("base")} onLoad={(event) => checkPreviewSize(base, event.currentTarget, () => onBroken("base"))} />
      <img src={compareFileOf(other)} alt="" draggable={false} referrerPolicy="no-referrer" style={{ opacity: second ? 1 : 0 }} onError={() => onBroken("other")} onLoad={(event) => checkPreviewSize(other, event.currentTarget, () => onBroken("other"))} />
      <div className="lx-cmp-note lx-cmp-flick">
        <button type="button" className="lx-btn" title={label} aria-label={label} aria-pressed={paused} onClick={() => setPaused((was) => !was)}>{paused ? <Play size={16} /> : <Pause size={16} />}</button>
        {paused ? (
          <>
            <button type="button" className="lx-link" aria-pressed={!second} onClick={() => setSecond(false)}>{t("viewer.compare.this")}</button>
            <button type="button" className="lx-link" aria-pressed={second} onClick={() => setSecond(true)}>{t("viewer.compare.other")}</button>
          </>
        ) : (
          <span aria-hidden="true">{second ? t("viewer.compare.other") : t("viewer.compare.this")}</span>
        )}
      </div>
    </div>
  );
}

export type CompareProps = {
  archive?: ReactNode;
  options: CompareOption[];
  onOther: (id: string) => void;
  mode: CompareMode;
  onMode: (mode: CompareMode) => void;
  onClose: () => void;
} & (
  | { base: LightboxItem; other: LightboxItem | null; live?: undefined }
  | {
    base: PreviewItem | null;
    other: PreviewItem | null;
    live: { onBase: (id: string) => void; unavailable: string | null };
  }
);

/** The two pictures over each other inside the viewer's stage: curtain, flicker or pixel difference. Each picture keeps its own proportion inside the shared box. */
export default function Compare({ base, other, options, onOther, mode, onMode, onClose, live, archive }: CompareProps) {
  const { t, i18n } = useTranslation();
  const area = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [room, setRoom] = useState<Box | null>(null);
  const [broken, setBroken] = useState<{ pair: string; which: Which } | null>(null);
  const [failedFrames, setFailedFrames] = useState<ReadonlySet<string>>(() => new Set());
  const isLive = live !== undefined;
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setRoom({ w: el.clientWidth, h: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (isLive) closeButton.current?.focus();
  }, [isLive]);
  const dims = base && base.width > 0 && base.height > 0 ? { w: base.width, h: base.height } : { w: 1024, h: 1024 };
  const scale = room ? fitScale(dims.w, dims.h, room.w, room.h, { ...ROOM, bottom: BAR_ROOM }) : 1;
  const box = { w: Math.round(dims.w * scale), h: Math.round(dims.h * scale) };
  const baseId = base?.id;
  const otherId = other?.id;
  const pair = JSON.stringify([baseId, otherId]);
  const lost = broken !== null && broken.pair === pair ? broken.which : null;
  const onBroken = useCallback((which: Which) => {
    const id = which === "base" ? baseId : otherId;
    if (isLive && id !== undefined) {
      setFailedFrames((failed) => new Set(failed).add(id));
    } else {
      setBroken({ pair, which });
    }
  }, [baseId, otherId, isLive, pair]);
  const failed = isLive && [base, other].find((item) => item && "jobId" in item &&
    (failedFrames.has(item.id) || options.some((one) => one.id === item.id && one.unavailable)));
  const unavailable = live?.unavailable || (failed && "jobId" in failed
    ? t("viewer.compare.unavailableStep", { step: failed.frame.toLocaleString(i18n.language) })
    : null);
  const canCompare = base && other && !unavailable;
  const option = (one: CompareOption, selectedOpposite?: string) => (
    <option key={one.id} value={one.id} disabled={one.unavailable || failedFrames.has(one.id) || one.id === selectedOpposite}>{one.label}</option>
  );
  return (
    <div className="lx-cmp" ref={area} role={isLive ? "dialog" : undefined} aria-label={isLive ? t("viewer.compare.steps") : undefined}
      onKeyDown={isLive ? (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } : undefined}>
      <div className={isLive ? "lx-cmp-bar w-max flex-wrap justify-center" : "lx-cmp-bar"} role="toolbar" aria-label={t("viewer.compare.title")}>
        <div className="lx-cmp-modes" role="radiogroup" aria-label={t("viewer.compare.mode")}>
          {COMPARE_MODES.map((one) => {
            const Icon = ICONS[one];
            return (
              <button key={one} type="button" role="radio" aria-checked={mode === one} className="lx-btn" title={t(`viewer.compare.${one}`)} aria-label={t(`viewer.compare.${one}`)} disabled={isLive && !canCompare} onClick={() => onMode(one)}>
                <Icon size={18} />
              </button>
            );
          })}
        </div>
        {live && (
          <label className="lx-cmp-pick">
            <span>{t("viewer.compare.firstStep")}</span>
            <select value={baseId ?? ""} onChange={(event) => live.onBase(event.target.value)} disabled={!!live.unavailable || options.length === 0}>
              {!base && <option value="">{t("viewer.compare.choose")}</option>}
              {options.map((one) => option(one, otherId))}
            </select>
          </label>
        )}
        {live ? <label className="lx-cmp-pick">
          <span>{t("viewer.compare.secondStep")}</span>
          <select value={otherId ?? ""} onChange={(event) => onOther(event.target.value)} disabled={!!live?.unavailable || options.length === 0}>
            {!other && <option value="">{t("viewer.compare.choose")}</option>}
            {options.map((one) => option(one, isLive ? baseId : undefined))}
          </select>
        </label> : <PairPicker options={options} value={otherId} onPick={onOther} />}
        {archive}
        <button ref={closeButton} type="button" className="lx-btn" title={t("viewer.compare.close")} aria-label={t("viewer.compare.close")} onClick={onClose}><X size={18} /></button>
      </div>
      {!isLive && !other && !archive && <p className="lx-cmp-empty">{t("viewer.compare.none")}</p>}
      {unavailable && <p className="lx-cmp-note bad" role="alert">{unavailable}</p>}
      {lost && <p className="lx-cmp-note bad" role="alert">{lost === "base" ? t("viewer.failed") : t("viewer.compare.pictureFailed")}</p>}
      {canCompare && mode === "curtain" && <Curtain key={isLive ? pair : undefined} base={base} other={other} box={box} onBroken={onBroken} />}
      {canCompare && mode === "flicker" && <Flicker key={isLive ? pair : undefined} base={base} other={other} box={box} onBroken={onBroken} />}
      {canCompare && mode === "difference" && <Difference key={isLive ? pair : undefined} base={base} other={other} box={box} onBroken={onBroken} />}
    </div>
  );
}
