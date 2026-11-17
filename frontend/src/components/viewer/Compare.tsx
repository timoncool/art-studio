import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Columns2, Contrast, Pause, Play, SplitSquareHorizontal, X } from "lucide-react";
import { fileOf, fitScale, ROOM, type LightboxItem } from "./lightboxLogic";
import { COMPARE_MODES, differenceOf, DIFFERENCE_GAIN, dividerAt, FLICKER_MS, moveDivider, reasonOf, sameShape, ViewerError, type CompareMode } from "./viewerLogic";

const MAX_SIDE = 2048;
const BAR_ROOM = 72;
const ICONS = { curtain: SplitSquareHorizontal, flicker: Columns2, difference: Contrast } as const;
const SHAPE = "viewer.compare.differentShape";

type Box = { w: number; h: number };
export type CompareOption = { id: string; label: string };

async function bitmapOf(url: string): Promise<ImageBitmap> {
  const answer = await fetch(url);
  if (!answer.ok) throw new ViewerError("viewer.error.http", { status: answer.status });
  return createImageBitmap(await answer.blob());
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

function Difference({ base, other, box }: { base: LightboxItem; other: LightboxItem; box: Box }) {
  const { t } = useTranslation();
  const canvas = useRef<HTMLCanvasElement>(null);
  const baseUrl = fileOf(base);
  const otherUrl = fileOf(other);
  const key = `${baseUrl}|${otherUrl}`;
  const remote = !!(base.remote || other.remote);
  const [done, setDone] = useState<Outcome | null>(null);
  useEffect(() => {
    let current = true;
    Promise.all([bitmapOf(baseUrl), bitmapOf(otherUrl)])
      .then(([a, b]) => {
        try {
          if (!sameShape(a.width, a.height, b.width, b.height)) {
            throw new ViewerError(SHAPE, { a: `${a.width} × ${a.height}`, b: `${b.width} × ${b.height}` });
          }
          const shrink = Math.min(1, MAX_SIDE / Math.max(a.width, a.height));
          const w = Math.max(1, Math.round(a.width * shrink));
          const h = Math.max(1, Math.round(a.height * shrink));
          const { data, changed } = differenceOf(pixelsOf(a, w, h), pixelsOf(b, w, h), DIFFERENCE_GAIN);
          if (!current || !canvas.current) return;
          canvas.current.width = w;
          canvas.current.height = h;
          canvas.current.getContext("2d")?.putImageData(new ImageData(data, w, h), 0, 0);
          setDone({ key, changed, total: w * h });
        } finally {
          a.close();
          b.close();
        }
      })
      .catch((error: unknown) => {
        if (!current) return;
        const reason = reasonOf(error instanceof TypeError && remote ? new ViewerError("viewer.error.crossOrigin") : error, t);
        setDone({ key, failed: error instanceof ViewerError && error.key === SHAPE ? reason : t("viewer.compare.failed", { reason }) });
      });
    return () => { current = false; };
  }, [baseUrl, otherUrl, key, remote, t]);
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
type Pair = { base: LightboxItem; other: LightboxItem; box: Box; onBroken: (which: Which) => void };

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
      <img src={fileOf(base)} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => onBroken("base")} />
      <img src={fileOf(other)} alt="" draggable={false} referrerPolicy="no-referrer" style={{ clipPath: `inset(0 0 0 ${position}%)` }} onError={() => onBroken("other")} />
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
      <img src={fileOf(base)} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => onBroken("base")} />
      <img src={fileOf(other)} alt="" draggable={false} referrerPolicy="no-referrer" style={{ opacity: second ? 1 : 0 }} onError={() => onBroken("other")} />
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
  base: LightboxItem;
  other: LightboxItem | null;
  options: CompareOption[];
  onOther: (id: string) => void;
  mode: CompareMode;
  onMode: (mode: CompareMode) => void;
  onClose: () => void;
};

/** The two pictures over each other inside the viewer's stage: curtain, flicker or pixel difference. Each picture keeps its own proportion inside the shared box. */
export default function Compare({ base, other, options, onOther, mode, onMode, onClose }: CompareProps) {
  const { t } = useTranslation();
  const area = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Box | null>(null);
  const [broken, setBroken] = useState<{ pair: string; which: Which } | null>(null);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setRoom({ w: el.clientWidth, h: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const dims = base.width > 0 && base.height > 0 ? { w: base.width, h: base.height } : { w: 1024, h: 1024 };
  const scale = room ? fitScale(dims.w, dims.h, room.w, room.h, { ...ROOM, bottom: BAR_ROOM }) : 1;
  const box = { w: Math.round(dims.w * scale), h: Math.round(dims.h * scale) };
  const pair = `${base.id}|${other?.id ?? ""}`;
  const lost = broken !== null && broken.pair === pair ? broken.which : null;
  const onBroken = (which: Which) => setBroken({ pair, which });
  return (
    <div className="lx-cmp" ref={area}>
      <div className="lx-cmp-bar" role="toolbar" aria-label={t("viewer.compare.title")}>
        <div className="lx-cmp-modes" role="radiogroup" aria-label={t("viewer.compare.mode")}>
          {COMPARE_MODES.map((one) => {
            const Icon = ICONS[one];
            return (
              <button key={one} type="button" role="radio" aria-checked={mode === one} className="lx-btn" title={t(`viewer.compare.${one}`)} aria-label={t(`viewer.compare.${one}`)} onClick={() => onMode(one)}>
                <Icon size={18} />
              </button>
            );
          })}
        </div>
        <label className="lx-cmp-pick">
          <span>{t("viewer.compare.with")}</span>
          <select value={other?.id ?? ""} onChange={(event) => onOther(event.target.value)} disabled={options.length === 0}>
            {!other && <option value="">{t("viewer.compare.choose")}</option>}
            {options.map((one) => <option key={one.id} value={one.id}>{one.label}</option>)}
          </select>
        </label>
        <button type="button" className="lx-btn" title={t("viewer.compare.close")} aria-label={t("viewer.compare.close")} onClick={onClose}><X size={18} /></button>
      </div>
      {!other && <p className="lx-cmp-empty">{t("viewer.compare.none")}</p>}
      {lost && <p className="lx-cmp-note bad" role="alert">{lost === "base" ? t("viewer.failed") : t("viewer.compare.pictureFailed")}</p>}
      {other && mode === "curtain" && <Curtain base={base} other={other} box={box} onBroken={onBroken} />}
      {other && mode === "flicker" && <Flicker base={base} other={other} box={box} onBroken={onBroken} />}
      {other && mode === "difference" && <Difference base={base} other={other} box={box} />}
    </div>
  );
}
