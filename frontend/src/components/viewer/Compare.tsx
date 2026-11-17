import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Columns2, Contrast, SplitSquareHorizontal, X } from "lucide-react";
import { fileOf, fitScale, ROOM, type LightboxItem } from "./lightboxLogic";
import { COMPARE_MODES, differenceOf, DIFFERENCE_GAIN, dividerAt, FLICKER_MS, moveDivider, type CompareMode } from "./viewerLogic";

const MAX_SIDE = 2048;
const BAR_ROOM = 72;
const ICONS = { curtain: SplitSquareHorizontal, flicker: Columns2, difference: Contrast } as const;

type Box = { w: number; h: number };
export type CompareOption = { id: string; label: string };

async function pixelsOf(url: string, w: number, h: number): Promise<Uint8ClampedArray> {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${answer.status} ${url}`);
  const bitmap = await createImageBitmap(await answer.blob());
  try {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("no 2d canvas");
    context.drawImage(bitmap, 0, 0, w, h);
    return context.getImageData(0, 0, w, h).data;
  } finally {
    bitmap.close();
  }
}

function Difference({ base, other, box }: { base: LightboxItem; other: LightboxItem; box: Box }) {
  const { t } = useTranslation();
  const canvas = useRef<HTMLCanvasElement>(null);
  const baseUrl = fileOf(base);
  const otherUrl = fileOf(other);
  const width = base.width > 0 ? base.width : 1024;
  const height = base.height > 0 ? base.height : 1024;
  const key = `${baseUrl}|${otherUrl}|${width}x${height}`;
  const [done, setDone] = useState<{ key: string; changed: number; total: number } | { key: string; failed: string } | null>(null);
  useEffect(() => {
    let current = true;
    const shrink = Math.min(1, MAX_SIDE / Math.max(width, height));
    const w = Math.max(1, Math.round(width * shrink));
    const h = Math.max(1, Math.round(height * shrink));
    Promise.all([pixelsOf(baseUrl, w, h), pixelsOf(otherUrl, w, h)])
      .then(([a, b]) => {
        if (!current || !canvas.current) return;
        const { data, changed } = differenceOf(a, b, DIFFERENCE_GAIN);
        canvas.current.width = w;
        canvas.current.height = h;
        canvas.current.getContext("2d")?.putImageData(new ImageData(data, w, h), 0, 0);
        setDone({ key, changed, total: w * h });
      })
      .catch((error: unknown) => {
        if (current) setDone({ key, failed: error instanceof Error ? error.message : String(error) });
      });
    return () => { current = false; };
  }, [baseUrl, otherUrl, width, height, key]);
  const state = done && done.key === key ? done : null;
  return (
    <>
      <canvas ref={canvas} className="lx-diff" style={{ width: box.w, height: box.h }} aria-label={t("viewer.compare.differenceImage")} />
      {!state && <p className="lx-cmp-note">{t("viewer.compare.working")}</p>}
      {state && "failed" in state && <p className="lx-cmp-note bad" role="alert">{t("viewer.compare.failed", { reason: state.failed })}</p>}
      {state && "changed" in state && (
        <p className="lx-cmp-note" role="status">
          {state.changed === 0 ? t("viewer.compare.identical") : t("viewer.compare.changed", { percent: ((state.changed / state.total) * 100).toFixed(1) })}
        </p>
      )}
    </>
  );
}

function Curtain({ base, other, box }: { base: LightboxItem; other: LightboxItem; box: Box }) {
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
      <img src={fileOf(base)} alt="" draggable={false} referrerPolicy="no-referrer" />
      <img src={fileOf(other)} alt="" draggable={false} referrerPolicy="no-referrer" style={{ clipPath: `inset(0 0 0 ${position}%)` }} />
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

function Flicker({ base, other, box }: { base: LightboxItem; other: LightboxItem; box: Box }) {
  const { t } = useTranslation();
  const [second, setSecond] = useState(false);
  useEffect(() => {
    const timer = window.setInterval(() => setSecond((shown) => !shown), FLICKER_MS);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="lx-cmp-frame" style={{ width: box.w, height: box.h }}>
      <img src={fileOf(base)} alt="" draggable={false} referrerPolicy="no-referrer" />
      <img src={fileOf(other)} alt="" draggable={false} referrerPolicy="no-referrer" style={{ opacity: second ? 1 : 0 }} />
      <p className="lx-cmp-note" role="status">{second ? t("viewer.compare.other") : t("viewer.compare.this")}</p>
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

/** The two pictures over each other inside the viewer's stage: curtain, flicker or pixel difference. */
export default function Compare({ base, other, options, onOther, mode, onMode, onClose }: CompareProps) {
  const { t } = useTranslation();
  const area = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Box | null>(null);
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
      {other && mode === "curtain" && <Curtain base={base} other={other} box={box} />}
      {other && mode === "flicker" && <Flicker base={base} other={other} box={box} />}
      {other && mode === "difference" && <Difference base={base} other={other} box={box} />}
    </div>
  );
}
