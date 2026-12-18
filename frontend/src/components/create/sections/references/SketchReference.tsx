import { Brush, Eraser, Undo2 } from "lucide-react";
import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import type { Size } from "../../../../lib/art";
import { encodePng } from "../../../canvas/canvasPixels";
import { currentProjectVersion } from "../../../projects/current";
import { addFiles } from "./actions";
import { noticeNotKept } from "./store";

type Point = { x: number; y: number };
type Stroke = { ink: string; width: number; points: Point[] };

function draw(ctx: CanvasRenderingContext2D, stroke: Stroke, start = 0) {
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.lineWidth = stroke.width;
  ctx.strokeStyle = stroke.ink;
  const point = stroke.points[start];
  ctx.beginPath();
  ctx.moveTo(point.x, point.y);
  for (let i = start; i < stroke.points.length; i++) ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
  ctx.stroke();
}

function Paper({ size, disabled }: { size: Size; disabled: boolean }) {
  const { t } = useTranslation();
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const active = useRef<number | null>(null);
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [eraser, setEraser] = useState(false);
  const [width, setWidth] = useState(12);
  const color = useRef<HTMLInputElement>(null);
  const repaint = () => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return noticeNotKept(new Error("canvas_unavailable"));
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    for (const stroke of strokes.current) draw(ctx, stroke);
  };
  useLayoutEffect(repaint, []);
  const point = (event: PointerEvent<HTMLCanvasElement>) => {
    const el = event.currentTarget;
    const box = el.getBoundingClientRect();
    return { x: (event.clientX - box.left) * el.width / box.width, y: (event.clientY - box.top) * el.height / box.height };
  };
  const apply = async () => {
    const el = canvas.current;
    if (!el || busy || disabled || !count) return;
    const project = currentProjectVersion();
    setBusy(true);
    try {
      const png = await encodePng(el);
      if (el.isConnected && project === currentProjectVersion()) await addFiles([png]);
    } catch (problem) {
      if (el.isConnected && project === currentProjectVersion()) noticeNotKept(problem);
    } finally {
      setBusy(false);
    }
  };
  const finish = (event: PointerEvent<HTMLCanvasElement>) => {
    if (active.current === event.pointerId) active.current = null;
  };
  const extend = (event: PointerEvent<HTMLCanvasElement>) => {
    if (active.current !== event.pointerId) return;
    const stroke = strokes.current.at(-1);
    const ctx = event.currentTarget.getContext("2d");
    if (!stroke || !ctx) return;
    const next = point(event);
    const previous = stroke.points.at(-1)!;
    if (previous.x === next.x && previous.y === next.y) return;
    stroke.points.push(next);
    draw(ctx, stroke, stroke.points.length - 2);
  };
  return <div className="grid gap-2">
    <canvas ref={canvas} width={size.width} height={size.height} className="max-h-80 max-w-full justify-self-center rounded-lg touch-none cursor-crosshair"
      aria-label={t("create.drawReference")}
      onPointerDown={(event) => {
        if (active.current !== null || event.button !== 0 || busy) return;
        const ctx = event.currentTarget.getContext("2d");
        if (!ctx) return noticeNotKept(new Error("canvas_unavailable"));
        event.currentTarget.setPointerCapture(event.pointerId);
        active.current = event.pointerId;
        const stroke = { ink: eraser ? "white" : color.current!.value, width, points: [point(event)] };
        strokes.current.push(stroke);
        draw(ctx, stroke);
        setCount(strokes.current.length);
      }}
      onPointerMove={extend}
      onPointerUp={event => { extend(event); finish(event); }}
      onPointerCancel={finish}
      onLostPointerCapture={finish} />
    <div className="flex items-center gap-1">
      <input type="color" ref={color} className="w-8" aria-label={t("canvas.brush.foreground")} onChange={() => setEraser(false)} />
      <input type="range" className="min-w-0 flex-1" min={1} max={100} value={width} aria-label={t("canvas.brush.size")} onChange={e => setWidth(Number(e.target.value))} />
      <button className="cr-icon" type="button" aria-label={t("create.tool.eraser")} aria-pressed={eraser} onClick={() => setEraser(!eraser)}><Eraser size={16} /></button>
      <button className="cr-icon" type="button" aria-label={t("create.refs.undo")} disabled={!count || busy} onClick={() => {
        active.current = null;
        strokes.current.pop();
        setCount(strokes.current.length);
        repaint();
      }}><Undo2 size={16} /></button>
    </div>
    <button className="cr-chip cr-small" type="button" disabled={!count || busy || disabled} onClick={() => void apply()}>{t("create.cell.toReference")}</button>
  </div>;
}

export default function SketchReference({ size, disabled }: { size: Size; disabled: boolean }) {
  const { t } = useTranslation();
  const [paper, setPaper] = useState<Size | null>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button className="cr-chip cr-small" type="button" aria-expanded={open} disabled={disabled && !paper} onClick={() => {
      if (!paper) setPaper(size);
      setOpen(!open);
    }}><Brush size={16} />{t("create.drawReference")}</button>
    {paper && <div hidden={!open}><Paper size={paper} disabled={disabled} /></div>}
  </>;
}
