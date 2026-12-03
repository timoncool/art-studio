import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftRight, Brush, Eraser, Hand, Lasso, Move, Pipette, RotateCcw, SquareDashed } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Tip } from "../../Hint";
import { ArtError } from "../../../lib/art";
import { resolveKey } from "../../../lib/keymap";
import { currentOverrides, hasHandler, isPaletteOpen, isRecording, useKeyAction, useKeymap, withKey } from "../../../lib/keyStore";
import { modalOpen } from "../../../lib/modal";
import { comboOf, typingIn } from "../../../lib/shortcuts";
import { brushRange, brushValue, lassoSelection, rectSelection, sampleTransparency, selectionMask, SelectionMaskSizeError, type BrushSettings, type CanvasSelection, type Point } from "./toolsInput";
import "./tools.css";

type CanvasHost = {
  doc: {
    pid: string;
    id: string;
    width: number;
    height: number;
    layers: ReadonlyArray<{ id: string; name: string; kind: string; visible: boolean; locked: boolean }>;
  };
  viewport: HTMLElement;
  selection: CanvasSelection | null;
  tool: string;
  settings: BrushSettings;
  activeLayerId: string | null;
  temporaryPan: boolean;
  setTool(id: string): void;
  setBrush(patch: Partial<BrushSettings>): void;
  setTemporaryPan(on: boolean): void;
  setSelection(value: CanvasSelection | null): void;
  fit(): void;
  actual(): void;
  toDocument(clientX: number, clientY: number): Point;
  toViewport(point: Point): Point;
  sample(point: Point): Promise<string>;
};

type CanvasAddonProps = { host: CanvasHost; slots: { rail: HTMLElement; options: HTMLElement; viewport: HTMLElement } };

const GROUPS = [
  [{ id: "move", action: "tool-move", Icon: Move }, { id: "hand", action: "tool-hand", Icon: Hand }],
  [{ id: "rect", action: "tool-marquee", Icon: SquareDashed }, { id: "lasso", action: "tool-lasso", Icon: Lasso }],
  [{ id: "brush", action: "tool-brush", Icon: Brush }, { id: "eraser", action: "tool-eraser", Icon: Eraser }, { id: "eyedropper", action: "tool-eyedropper", Icon: Pipette }],
] as const;

type ManualTool = (typeof GROUPS)[number][number];
type GestureTool = "rect" | "lasso" | "eyedropper";
type Preview = { tool: "rect" | "lasso"; points: readonly Point[] };
const STATUS = {
  sampleTransparent: "canvas.tool.sampleTransparent",
  sampleUnavailable: "canvas.tool.sampleUnavailable",
} as const;
type Status = (typeof STATUS)[keyof typeof STATUS] | { selectionError: unknown } | { sampleError: unknown };
type SelectionWork = { coverage: CanvasSelection | null };
type BrushField = keyof typeof brushRange;
const BRUSH_FIELDS: readonly BrushField[] = ["size", "hardness", "opacity"];
const COLORS = ["foreground", "background"] as const;
const CONTROLS = "button,input,select,textarea,a,[contenteditable],[role=button],[data-canvas-tools-ui]";

function selectionFailure(error: unknown): Status {
  console.error(error);
  return { selectionError: error };
}

function ToolButton({ tool: { id, action, Icon }, host }: { tool: ManualTool; host: CanvasHost }) {
  const { t } = useTranslation();
  const select = () => host.setTool(id);
  useKeyAction(action, select);
  const name = t(`canvas.tool.${id}`);
  return (
    <Tip text={withKey(name, action)}>
      <button type="button" aria-label={name} aria-pressed={host.tool === id} onClick={select}>
        <Icon size={17} aria-hidden />
      </button>
    </Tip>
  );
}

export default function ToolsRail(props: CanvasAddonProps) {
  const { pid, id } = props.host.doc;
  return <DocumentTools key={JSON.stringify([pid, id])} {...props} />;
}

function DocumentTools({ host, slots }: CanvasAddonProps) {
  const { t } = useTranslation();
  useKeymap();
  const latest = useRef(host);
  const versions = useRef({ sample: 0 });
  const selectionWork = useRef<SelectionWork>({ coverage: host.selection });
  const pendingInvert = useRef<{ work: SelectionWork; tail: Promise<void> } | null>(null);
  const cancelGesture = useRef<(() => void) | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const { width, height } = host.doc;
  const { tool, temporaryPan, viewport } = host;
  const { rail, options } = slots;
  useLayoutEffect(() => {
    if (host.selection !== latest.current.selection && host.selection !== selectionWork.current.coverage) {
      selectionWork.current = { coverage: host.selection };
    }
    latest.current = host;
  });
  useLayoutEffect(() => {
    return () => { selectionWork.current = { coverage: latest.current.selection }; };
  }, [viewport, width, height, host.setSelection]);

  function replaceSelectionWork() {
    const work: SelectionWork = { coverage: selectionWork.current.coverage };
    selectionWork.current = work;
    return work;
  }

  function publishSelection(work: SelectionWork, result: CanvasSelection | null) {
    const previous = work.coverage;
    // The next Invert can run before the host renders this commit.
    work.coverage = result;
    try {
      latest.current.setSelection(result);
    } catch (error) {
      work.coverage = previous;
      throw error;
    }
  }

  function updateBrush(field: BrushField, value: number) {
    const clamped = brushValue(field, value);
    if (clamped !== null) latest.current.setBrush({ [field]: clamped });
  }

  function swapColors() {
    versions.current.sample++;
    setStatus(null);
    const { settings, setBrush } = latest.current;
    setBrush({ foreground: settings.background, background: settings.foreground });
  }

  function resetColors() {
    versions.current.sample++;
    setStatus(null);
    latest.current.setBrush({ foreground: "#000000", background: "#ffffff" });
  }

  async function selectCoverage(work: SelectionWork, invert: boolean) {
    if (selectionWork.current !== work) return;
    const { doc } = latest.current;
    const { coverage } = work;
    try {
      const result = invert && coverage
        ? await selectionMask(coverage.mask, doc.width, doc.height, true)
        : await rectSelection({ x: 0, y: 0 }, { x: doc.width, y: doc.height }, doc.width, doc.height);
      if (selectionWork.current === work) publishSelection(work, result);
    } catch (error) {
      if (selectionWork.current === work) setStatus(selectionFailure(error));
    }
  }

  function invertSelection() {
    cancelGesture.current?.();
    setStatus(null);
    const previous = pendingInvert.current;
    const tail = previous?.work === selectionWork.current ? previous.tail : null;
    const work = tail ? selectionWork.current : replaceSelectionWork();
    const next = tail ? tail.then(() => selectCoverage(work, true)) : selectCoverage(work, true);
    pendingInvert.current = { work, tail: next };
    void next.then(() => {
      if (pendingInvert.current?.tail === next) pendingInvert.current = null;
    });
  }

  useKeyAction("canvas-brush-smaller", () => updateBrush("size", latest.current.settings.size - 1));
  useKeyAction("canvas-brush-larger", () => updateBrush("size", latest.current.settings.size + 1));
  useKeyAction("canvas-swap-colors", swapColors);
  useKeyAction("canvas-reset-colors", resetColors);
  useKeyAction("canvas-fit", () => latest.current.fit());
  useKeyAction("canvas-actual", () => latest.current.actual());
  useKeyAction("canvas-select-all", () => {
    cancelGesture.current?.();
    setStatus(null);
    void selectCoverage(replaceSelectionWork(), false);
  });
  useKeyAction("canvas-select-invert", invertSelection);
  useKeyAction("canvas-select-none", () => {
    cancelGesture.current?.();
    setStatus(null);
    publishSelection(replaceSelectionWork(), null);
  });

  useLayoutEffect(() => {
    let heldPan: { key: string; release: () => void } | null = null;
    const viewportFocus = (focus: EventTarget | null) => focus instanceof Element && viewport.contains(focus)
      && !typingIn(focus) && !focus.closest(CONTROLS)
      && focus.closest("[data-key-area]")?.getAttribute("data-key-area") === "canvas";
    const stop = () => {
      const held = heldPan;
      heldPan = null;
      held?.release();
    };
    const down = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isRecording() || isPaletteOpen() || modalOpen() || document.querySelector(".lx-overlay")) return;
      if (!viewportFocus(document.activeElement)) return;
      const physicalKey = event.code || event.key;
      if (heldPan?.key === physicalKey) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const combo = comboOf(event);
      const action = combo && resolveKey(combo, { area: "canvas", typing: false }, currentOverrides(), (id) => id === "canvas-pan" || hasHandler(id));
      if (!action || action.id !== "canvas-pan") return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || heldPan) return;
      const current = latest.current;
      cancelGesture.current?.();
      versions.current.sample++;
      heldPan = { key: physicalKey, release: () => current.setTemporaryPan(false) };
      current.setTemporaryPan(true);
    };
    const up = (event: KeyboardEvent) => {
      if (heldPan?.key === (event.code || event.key)) stop();
    };
    const focusout = (event: FocusEvent) => { if (!viewportFocus(event.relatedTarget)) stop(); };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", stop);
    document.addEventListener("focusout", focusout);
    return () => {
      stop();
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", stop);
      document.removeEventListener("focusout", focusout);
    };
  }, [viewport]);

  useLayoutEffect(() => {
    const requests = versions.current;
    let active: { pointerId: number; tool: GestureTool; points: Point[] } | null = null;
    const clear = () => {
      if (!active) return;
      const { pointerId } = active;
      active = null;
      if (viewport.hasPointerCapture(pointerId)) viewport.releasePointerCapture(pointerId);
      setPreview(null);
    };
    cancelGesture.current = clear;

    const down = (event: PointerEvent) => {
      if (tool !== "rect" && tool !== "lasso" && tool !== "eyedropper") return;
      if (active || temporaryPan || event.defaultPrevented || event.button !== 0 || !event.isPrimary) return;
      if (event.target instanceof Element && event.target.closest(CONTROLS)) return;
      if (document.activeElement !== viewport) viewport.focus({ preventScroll: true });
      event.preventDefault();
      const current = latest.current;
      const point = current.toDocument(event.clientX, event.clientY);
      viewport.setPointerCapture(event.pointerId);
      active = { pointerId: event.pointerId, tool, points: [point] };
      setStatus(null);
      if (tool === "eyedropper") requests.sample++;
      else setPreview({ tool, points: [point] });
    };
    const move = (event: PointerEvent) => {
      if (!active || active.pointerId !== event.pointerId || active.tool === "eyedropper") return;
      const point = latest.current.toDocument(event.clientX, event.clientY);
      if (active.tool === "rect") active.points[1] = point;
      else active.points.push(point);
      setPreview({ tool: active.tool, points: [...active.points] });
    };

    async function finish(event: PointerEvent) {
      if (!active || active.pointerId !== event.pointerId) return;
      const gesture = active;
      clear();
      const current = latest.current;
      const point = current.toDocument(event.clientX, event.clientY);
      if (gesture.tool === "eyedropper") {
        const request = ++requests.sample;
        const matches = () => request === requests.sample && latest.current.settings.foreground === current.settings.foreground;
        try {
          if (!(point.x >= 0 && point.x < width && point.y >= 0 && point.y < height)) {
            setStatus(STATUS.sampleUnavailable);
            return;
          }
          const color = await current.sample(point);
          if (!matches()) return;
          if (sampleTransparency(color)) setStatus(STATUS.sampleTransparent);
          else latest.current.setBrush({ foreground: color });
        } catch (error) {
          if (matches()) setStatus({ sampleError: error });
        }
        return;
      }

      const work = replaceSelectionWork();
      try {
        const result = gesture.tool === "rect"
          ? await rectSelection(gesture.points[0], point, width, height)
          : await lassoSelection([...gesture.points, point], width, height);
        if (selectionWork.current === work && result) publishSelection(work, result);
      } catch (error) {
        if (selectionWork.current === work) setStatus(selectionFailure(error));
      }
    }

    const up = (event: PointerEvent) => { void finish(event); };
    const cancel = (event: PointerEvent) => { if (active?.pointerId === event.pointerId) clear(); };
    viewport.addEventListener("pointerdown", down);
    viewport.addEventListener("pointermove", move);
    viewport.addEventListener("pointerup", up);
    viewport.addEventListener("pointercancel", cancel);
    viewport.addEventListener("lostpointercapture", cancel);
    return () => {
      clear();
      cancelGesture.current = null;
      requests.sample++;
      viewport.removeEventListener("pointerdown", down);
      viewport.removeEventListener("pointermove", move);
      viewport.removeEventListener("pointerup", up);
      viewport.removeEventListener("pointercancel", cancel);
      viewport.removeEventListener("lostpointercapture", cancel);
    };
  }, [viewport, tool, temporaryPan, width, height]);

  const paint = tool === "brush" || tool === "eraser";
  const activeLayer = host.doc.layers.find(({ id }) => id === host.activeLayerId);
  let message = "";
  if (paint && activeLayer) {
    const { name, kind, locked, visible } = activeLayer;
    if (locked) message = t("canvas.brush.locked", { name });
    else if (!visible || !["raster", "edit", "stroke"].includes(kind)) message = t("canvas.brush.unsupported", { name });
  } else if (tool === "eraser") message = t("canvas.brush.chooseLayer");
  if (status && typeof status !== "string") {
    if ("sampleError" in status) {
      const { sampleError } = status;
      message = t("canvas.error", {
        code: sampleError instanceof ArtError ? sampleError.code : "canvas_operation_failed",
        detail: sampleError instanceof Error ? sampleError.message : String(sampleError),
      });
    } else if (status.selectionError instanceof SelectionMaskSizeError) {
      const { selectionError } = status;
      const { actual, expected } = selectionError;
      message = t("canvas.tool.selectionSizeMismatch", {
        actualWidth: actual.width, actualHeight: actual.height,
        expectedWidth: expected.width, expectedHeight: expected.height,
      });
    } else message = t("canvas.tool.selectionFailed");
  } else if (status && tool === "eyedropper") message = t(status);

  return (
    <>
      {createPortal(
        <div className="canvas-manual-rail" data-key-area="canvas" role="group" aria-label={t("canvas.tool.label")}>
          {GROUPS.map((group) => (
            <div className="canvas-manual-group" key={group[0].id}>
              {group.map((entry) => <ToolButton key={entry.id} host={host} tool={entry} />)}
            </div>
          ))}
        </div>, rail)}
      {createPortal(
        <div className="canvas-manual-options" data-canvas-tools-ui data-key-area="canvas">
          {paint && BRUSH_FIELDS.map((field) => {
            const name = t(`canvas.brush.${field}`);
            return (
              <div className="canvas-manual-number" key={field} role="group" aria-label={name}>
                <span>{name}</span>
                <input type="range" aria-label={name} {...brushRange[field]} value={host.settings[field]} onChange={(event) => updateBrush(field, event.currentTarget.valueAsNumber)} />
                <input type="number" aria-label={name} {...brushRange[field]} value={host.settings[field]}
                  onChange={(event) => updateBrush(field, event.currentTarget.valueAsNumber)}
                  onKeyDown={(event) => { if (comboOf(event) === "Ctrl+A") event.stopPropagation(); }} />
              </div>
            );
          })}
          {(tool === "brush" || tool === "eyedropper") && (
            <div className="canvas-manual-colors">
              {COLORS.map((field) => {
                const name = t(`canvas.brush.${field}`);
                return <Tip text={name} key={field}>
                  <label className="canvas-manual-swatch" style={{ backgroundColor: host.settings[field] }}>
                    <input type="color" aria-label={name} value={host.settings[field]} onChange={(event) => {
                      versions.current.sample++;
                      setStatus(null);
                      latest.current.setBrush({ [field]: event.currentTarget.value });
                    }} />
                  </label>
                </Tip>;
              })}
              <Tip text={withKey(t("canvas.brush.swap"), "canvas-swap-colors")}>
                <button type="button" aria-label={t("canvas.brush.swap")} onClick={swapColors}><ArrowLeftRight size={15} aria-hidden /></button>
              </Tip>
              <Tip text={withKey(t("canvas.brush.reset"), "canvas-reset-colors")}>
                <button type="button" aria-label={t("canvas.brush.reset")} onClick={resetColors}><RotateCcw size={15} aria-hidden /></button>
              </Tip>
            </div>
          )}
          <span className="canvas-manual-status" role="status">{message}</span>
        </div>, options)}
      {preview && preview.tool === tool && !temporaryPan && createPortal(
        <SelectionPreview preview={preview} toViewport={host.toViewport} />, slots.viewport)}
    </>
  );
}

function SelectionPreview({ preview, toViewport }: { preview: Preview; toViewport(point: Point): Point }) {
  const points = preview.points.map((point) => toViewport(point));
  const [from, to = from] = points;
  return (
    <svg className="canvas-manual-preview" aria-hidden="true">
      {preview.tool === "rect" ? <rect x={Math.min(from.x, to.x)} y={Math.min(from.y, to.y)} width={Math.abs(from.x - to.x)} height={Math.abs(from.y - to.y)} />
        : <polygon fillRule="evenodd" points={points.map(({ x, y }) => `${x},${y}`).join(" ")} />}
    </svg>
  );
}
