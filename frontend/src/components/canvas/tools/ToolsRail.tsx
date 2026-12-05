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
import type { PixelSample } from "../CanvasSurface";
import { visibleStageWidth } from "../canvasPixels";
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
  sampleNeighborhood(point: Point): Promise<PixelSample>;
};

type CanvasAddonProps = { host: CanvasHost; slots: { rail: HTMLElement; options: HTMLElement; viewport: HTMLElement; inspector: Element | null } };

const GROUPS = [
  [{ id: "move", action: "tool-move", Icon: Move }, { id: "hand", action: "tool-hand", Icon: Hand }],
  [{ id: "rect", action: "tool-marquee", Icon: SquareDashed }, { id: "lasso", action: "tool-lasso", Icon: Lasso }],
  [{ id: "brush", action: "tool-brush", Icon: Brush }, { id: "eraser", action: "tool-eraser", Icon: Eraser }, { id: "eyedropper", action: "tool-eyedropper", Icon: Pipette }],
] as const;

type ManualTool = (typeof GROUPS)[number][number];
type GestureTool = "rect" | "lasso";
type Preview = { tool: GestureTool; points: readonly Point[] };
type Loupe = { at: Point; pixels: PixelSample };
type Pick = { foreground: string; pointer: number | null; pending: boolean; color: string | null };
const STATUS = {
  sampleTransparent: "canvas.tool.sampleTransparent",
  sampleUnavailable: "canvas.tool.sampleUnavailable",
} as const;
type SampleStatus = (typeof STATUS)[keyof typeof STATUS] | { sampleError: unknown };
type Status = { selectionError: unknown };
type SelectionWork = { coverage: CanvasSelection | null };
type BrushField = keyof typeof brushRange;
const BRUSH_FIELDS: readonly BrushField[] = ["size", "hardness", "opacity"];
const COLORS = ["foreground", "background"] as const;
const CONTROLS = "button,input,select,textarea,a,[contenteditable],[role=button],[data-canvas-tools-ui]";

function viewportFocus(viewport: HTMLElement, focus: EventTarget | null) {
  return focus instanceof Element && viewport.contains(focus) && !typingIn(focus) && !focus.closest(CONTROLS)
    && focus.closest("[data-key-area]")?.getAttribute("data-key-area") === "canvas";
}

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
  const selectionWork = useRef<SelectionWork>({ coverage: host.selection });
  const pendingInvert = useRef<{ work: SelectionWork; tail: Promise<void> } | null>(null);
  const cancelGesture = useRef<(() => void) | null>(null);
  const cancelSample = useRef<(() => void) | null>(null);
  const pointerAt = useRef<Point | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loupe, setLoupe] = useState<Loupe | null>(null);
  const [tentativeColor, setTentativeColor] = useState<string | null>(null);
  const [sampleStatus, setSampleStatus] = useState<{ tool: string; status: SampleStatus; hover: boolean } | null>(null);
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
  useLayoutEffect(() => () => setSampleStatus(null), [tool]);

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
    cancelSample.current?.();
    setSampleStatus(null);
    setStatus(null);
    const { settings, setBrush } = latest.current;
    setBrush({ foreground: settings.background, background: settings.foreground });
  }

  function resetColors() {
    cancelSample.current?.();
    setSampleStatus(null);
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
    const stop = () => {
      const held = heldPan;
      heldPan = null;
      held?.release();
    };
    const down = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isRecording() || isPaletteOpen() || modalOpen() || document.querySelector(".lx-overlay")) return;
      if (!viewportFocus(viewport, document.activeElement)) return;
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
      cancelSample.current?.();
      heldPan = { key: physicalKey, release: () => current.setTemporaryPan(false) };
      current.setTemporaryPan(true);
    };
    const up = (event: KeyboardEvent) => {
      if (heldPan?.key === (event.code || event.key)) stop();
    };
    const focusout = (event: FocusEvent) => { if (!viewportFocus(viewport, event.relatedTarget)) stop(); };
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
      if (tool !== "rect" && tool !== "lasso") return;
      if (active || temporaryPan || event.defaultPrevented || event.button !== 0 || !event.isPrimary) return;
      if (event.target instanceof Element && event.target.closest(CONTROLS)) return;
      if (document.activeElement !== viewport) viewport.focus({ preventScroll: true });
      event.preventDefault();
      const current = latest.current;
      const point = current.toDocument(event.clientX, event.clientY);
      viewport.setPointerCapture(event.pointerId);
      active = { pointerId: event.pointerId, tool, points: [point] };
      setStatus(null);
      setPreview({ tool, points: [point] });
    };
    const move = (event: PointerEvent) => {
      if (!active || active.pointerId !== event.pointerId) return;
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
      viewport.removeEventListener("pointerdown", down);
      viewport.removeEventListener("pointermove", move);
      viewport.removeEventListener("pointerup", up);
      viewport.removeEventListener("pointercancel", cancel);
      viewport.removeEventListener("lostpointercapture", cancel);
    };
  }, [viewport, tool, temporaryPan, width, height]);

  useLayoutEffect(() => {
    let heldAlt: string | null = null;
    let pick: Pick | null = null;
    let request = 0;
    let hovering = false;
    const reportSample = (status: SampleStatus, hover = false) => setSampleStatus((previous) =>
      hover && previous?.tool === tool && !previous.hover ? previous : { tool, status, hover });
    const begin = (): Pick => ({ foreground: latest.current.settings.foreground, pointer: null, pending: false, color: null });
    const release = () => {
      if (!pick || pick.pointer === null) return;
      const pointer = pick.pointer;
      pick.pointer = null;
      if (viewport.hasPointerCapture(pointer)) viewport.releasePointerCapture(pointer);
    };
    const hide = () => {
      hovering = false;
      request++;
      setLoupe(null);
      setSampleStatus((previous) => previous?.hover ? null : previous);
    };
    const cancel = () => {
      release();
      pick = null;
      hide();
      setTentativeColor(null);
      viewport.removeAttribute("data-eyedropper");
    };
    cancelSample.current = cancel;

    const commitSample = (session: Pick) => {
      cancel();
      if (session.color !== null && latest.current.settings.foreground === session.foreground) {
        try {
          latest.current.setBrush({ foreground: session.color });
          setSampleStatus(null);
        } catch (error) {
          reportSample({ sampleError: error });
        }
      }
    };

    async function read(at: Point, finish: Pick | null = null) {
      const version = ++request;
      const current = latest.current;
      if (finish) finish.pending = true;
      else hovering = true;
      try {
        const point = current.toDocument(at.x, at.y);
        if (!(point.x >= 0 && point.x < width && point.y >= 0 && point.y < height)) {
          setLoupe(null);
          if (finish) reportSample(STATUS.sampleUnavailable);
          return;
        }
        const pixels = await current.sampleNeighborhood(point);
        if (version !== request) return;
        if (!finish || heldAlt) setLoupe({ at: current.toViewport(point), pixels });
        if (!finish) setSampleStatus((previous) => previous?.hover ? null : previous);
        else {
          if (sampleTransparency(pixels.color)) reportSample(STATUS.sampleTransparent);
          else {
            finish.color = pixels.color;
            setSampleStatus(null);
            if (heldAlt) setTentativeColor(pixels.color);
          }
        }
      } catch (error) {
        if (version === request) {
          setLoupe(null);
          reportSample({ sampleError: error }, !finish);
        }
      } finally {
        if (finish && version === request) {
          finish.pending = false;
          if (!heldAlt) commitSample(finish);
        }
      }
    }

    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isRecording() || isPaletteOpen() || modalOpen()
        || document.querySelector(".lx-overlay") || !viewportFocus(viewport, document.activeElement)) return;
      if (event.key === "Escape" && (pick || hovering || heldAlt !== null)) {
        if (pick) {
          event.preventDefault();
          event.stopPropagation();
        }
        cancel();
        setSampleStatus(null);
      } else if (event.key === "Alt" && tool !== "smart" && !temporaryPan && !event.ctrlKey && !event.shiftKey && !event.metaKey) {
        event.preventDefault();
        if (event.repeat || heldAlt !== null) return;
        cancelGesture.current?.();
        cancel();
        heldAlt = event.code || event.key;
        pick = begin();
        viewport.setAttribute("data-eyedropper", "");
        if (pointerAt.current) void read(pointerAt.current);
      }
    };
    const keyup = (event: KeyboardEvent) => {
      if (heldAlt !== (event.code || event.key)) return;
      event.preventDefault();
      heldAlt = null;
      viewport.removeAttribute("data-eyedropper");
      if (pick?.pending) setLoupe(null);
      else if (pick && pick.pointer === null) commitSample(pick);
      else cancel();
    };
    const stop = () => {
      heldAlt = null;
      cancel();
    };
    const focusout = (event: FocusEvent) => { if (!viewportFocus(viewport, event.relatedTarget)) stop(); };
    const leave = () => {
      pointerAt.current = null;
      if (pick?.pointer == null && !pick?.pending) hide();
    };
    const down = (event: PointerEvent) => {
      if (temporaryPan || (!heldAlt && tool !== "eyedropper") || event.defaultPrevented || event.button !== 0 || !event.isPrimary
        || (event.target instanceof Element && event.target.closest(CONTROLS))) return;
      event.preventDefault();
      const session = heldAlt ? pick : begin();
      if (!session || pick?.pointer != null) return;
      viewport.focus({ preventScroll: true });
      viewport.setPointerCapture(event.pointerId);
      request++;
      pick = session;
      session.pending = false;
      session.pointer = event.pointerId;
      session.color = null;
      setStatus(null);
      setTentativeColor(null);
    };
    const move = (event: PointerEvent) => {
      if (!event.isPrimary) return;
      pointerAt.current = { x: event.clientX, y: event.clientY };
      const enabled = !temporaryPan && (heldAlt ? pick !== null : tool === "eyedropper");
      if (enabled && !pick?.pending && (pick?.pointer === event.pointerId || event.buttons === 0)) void read(pointerAt.current);
    };
    const up = (event: PointerEvent) => {
      if (!pick || pick.pointer !== event.pointerId) return;
      const session = pick;
      release();
      if (!heldAlt) setLoupe(null);
      void read({ x: event.clientX, y: event.clientY }, session);
    };
    const cancelPointer = (event: PointerEvent) => { if (pick?.pointer === event.pointerId) cancel(); };
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", keyup, true);
    window.addEventListener("blur", stop);
    document.addEventListener("focusout", focusout);
    viewport.addEventListener("pointerdown", down, true);
    viewport.addEventListener("pointermove", move);
    viewport.addEventListener("pointerup", up);
    viewport.addEventListener("pointerleave", leave);
    viewport.addEventListener("pointercancel", cancelPointer);
    viewport.addEventListener("lostpointercapture", cancelPointer);
    return () => {
      stop();
      cancelSample.current = null;
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("keyup", keyup, true);
      window.removeEventListener("blur", stop);
      document.removeEventListener("focusout", focusout);
      viewport.removeEventListener("pointerdown", down, true);
      viewport.removeEventListener("pointermove", move);
      viewport.removeEventListener("pointerup", up);
      viewport.removeEventListener("pointerleave", leave);
      viewport.removeEventListener("pointercancel", cancelPointer);
      viewport.removeEventListener("lostpointercapture", cancelPointer);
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
  if (status) {
    if (status.selectionError instanceof SelectionMaskSizeError) {
      const { selectionError } = status;
      const { actual, expected } = selectionError;
      message = t("canvas.tool.selectionSizeMismatch", {
        actualWidth: actual.width, actualHeight: actual.height,
        expectedWidth: expected.width, expectedHeight: expected.height,
      });
    } else message = t("canvas.tool.selectionFailed");
  }
  if (sampleStatus?.tool === tool) {
    const { status: result } = sampleStatus;
    if (typeof result === "string") message = t(result);
    else {
      const { sampleError } = result;
      message = t("canvas.error", {
        code: sampleError instanceof ArtError ? sampleError.code : "canvas_operation_failed",
        detail: sampleError instanceof Error ? sampleError.message : String(sampleError),
      });
    }
  }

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
          {(tool === "brush" || tool === "eyedropper" || tentativeColor !== null) && (
            <div className="canvas-manual-colors">
              {COLORS.map((field) => {
                const name = t(`canvas.brush.${field}`);
                return <Tip text={name} key={field}>
                  <label className="canvas-manual-swatch" style={{ backgroundColor: field === "foreground" && tentativeColor !== null ? tentativeColor : host.settings[field] }}>
                    <input type="color" aria-label={name} value={host.settings[field]} onChange={(event) => {
                      cancelSample.current?.();
                      setSampleStatus(null);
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
      {loupe && createPortal(<PixelLoupe loupe={loupe} viewport={viewport} inspector={slots.inspector} />, slots.viewport)}
    </>
  );
}

function PixelLoupe({ loupe: { at, pixels }, viewport, inspector }: {
  loupe: Loupe; viewport: HTMLElement; inspector: Element | null;
}) {
  const { t, i18n } = useTranslation();
  const number = new Intl.NumberFormat(i18n.resolvedLanguage);
  const element = useRef<HTMLDivElement>(null);
  const { size, rgba, inside, rgb } = pixels;
  const center = Math.floor(inside.length / 2);
  useLayoutEffect(() => {
    const loupe = element.current;
    if (!loupe) return;
    const position = () => {
      const gap = 16;
      const width = inspector
        ? visibleStageWidth(viewport.getBoundingClientRect(), viewport.clientWidth, inspector.getBoundingClientRect())
        : viewport.clientWidth;
      loupe.style.maxWidth = `${width}px`;
      const maxLeft = Math.max(0, width - loupe.offsetWidth);
      const maxTop = Math.max(0, viewport.clientHeight - loupe.offsetHeight);
      const top = at.y + gap <= maxTop ? at.y + gap : at.y - gap - loupe.offsetHeight;
      loupe.style.left = `${Math.max(0, Math.min(at.x + gap, maxLeft))}px`;
      loupe.style.top = `${Math.max(0, Math.min(top, maxTop))}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(viewport);
    observer.observe(loupe);
    if (inspector) observer.observe(inspector);
    return () => observer.disconnect();
  }, [viewport, inspector, at.x, at.y]);

  return (
    <div className="canvas-pixel-loupe" ref={element}>
      <div className="canvas-pixel-grid" style={{ gridTemplateColumns: `repeat(${size}, 1fr)` }} aria-hidden="true">
        {Array.from(inside, (inDocument, index) => {
          const offset = index * 4;
          const backgroundColor = inDocument
            ? `rgba(${rgba[offset]}, ${rgba[offset + 1]}, ${rgba[offset + 2]}, ${rgba[offset + 3] / 255})` : undefined;
          return <span key={index} data-outside={!inDocument} data-center={index === center} style={{ backgroundColor }} />;
        })}
      </div>
      <span>{t("canvas.tool.sampleRgb", { red: number.format(rgb[0]), green: number.format(rgb[1]), blue: number.format(rgb[2]) })}</span>
    </div>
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
