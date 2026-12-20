import PromptVoice from "../../voice/PromptVoice";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Crop, Minus, MousePointer2, Plus, WandSparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ApiError, SELECTION_CHANGED } from "../../../lib/api";
import { art, ArtError, type ModelCard } from "../../../lib/art";
import { isPaletteOpen, isRecording, pressed, useKeymap, withKey } from "../../../lib/keyStore";
import { typingIn } from "../../../lib/shortcuts";
import ExtendContext from "../../create/ExtendContext";
import { extendControls, useCreate } from "../../create/createStore";
import { stripComments } from "../../create/prompt/syntax";
import { useKept } from "../../create/form/kept";
import { showInLibrary } from "../../library/libraryNav";
import { useChanged, SETTINGS_CHANGED } from "../../../lib/mcpBridge";
import { useCanvas } from "../canvasStore";
import type { CanvasDoc, CanvasInputView } from "../canvasTypes";
import MaskRegionPanel from "./MaskRegionPanel";
import RegionBar from "./RegionBar";
import ResultStrip from "./ResultStrip";
import {
  depthPixels, maskPng, operations, regionApi, regionError, requireSize, vision,
  type AddonProps, type Bounds, type Operation, type Point, type Run, type Selection, type VisionAsk, type VisionPort, type VisionStatus,
} from "./regionApi";
import {
  activeLayerMaskSource, hasVisiblePixels, hoverRequests, maskAlpha, maskCoverage, band, boxBetween, captureRegionSource, defaultOperation, deferDiscard, exactInsertion, frameBounds, frameFits, frameForAspect, frameSides, fullBounds,
  initialState, insertResult, MAX_BAND, MAX_FRAME_PIXELS, MAX_FRAME_SIDE, moveFrameEdge, operationReason, prepareRun, regionMethod, registeredMask,
  layerMaskName, rememberRun, requireSourceStamp, sides, smartPrompt, stageJob, summarizeMask, useRegion, verifySource, visionRequests, watchLayerMask,
  areaForModel, regionSampling, effectiveOperation, inpaintChoice, type Draft, type LayerMaskSource, type Reason, type RegionHost as Host, type RepeatableRun, type Staged,
} from "./regionState";
import { aspectInsets, percentInsets } from "./reframe";
import "./region.css";

function Projected({ host, bounds, children, className, label }: {
  host: Host; bounds: Bounds; children?: ReactNode; className: string; label: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    let animation = 0;
    const tick = () => {
      const start = host.toViewport(bounds);
      const end = host.toViewport({ x: bounds.x + bounds.width, y: bounds.y + bounds.height });
      element.style.transform = `translate(${start.x}px, ${start.y}px)`;
      element.style.width = `${end.x - start.x}px`;
      element.style.height = `${end.y - start.y}px`;
      animation = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(animation);
  }, [host, bounds]);
  return <div ref={box} className={`region-projected ${className}`} role={children ? "group" : "img"} aria-label={label}>{children}</div>;
}

function MaskOutline({ host, mask, preview }: { host: Host; mask: Blob; preview: boolean }) {
  const { t } = useTranslation();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [fault, setFault] = useState<{ mask: Blob; error: unknown } | null>(null);
  const { width, height } = host.doc;
  useLayoutEffect(() => {
    let cancelled = false;
    void maskCoverage(mask, { width, height }).then(cover => {
      if (cancelled || !canvas.current) return;
      const element = canvas.current;
      const context = element.getContext("2d");
      if (!context) throw new ApiError("mask_encoding", "");
      const image = context.createImageData(width, height);
      maskAlpha(cover, width, image.data);
      context.putImageData(image, 0, 0);
      context.save();
      context.globalCompositeOperation = "source-in";
      context.fillStyle = getComputedStyle(element).color;
      context.fillRect(0, 0, width, height);
      context.restore();
    }).catch((error: unknown) => {
      if (cancelled) return;
      canvas.current?.getContext("2d")?.clearRect(0, 0, width, height);
      setFault({ mask, error });
    });
    return () => { cancelled = true; };
  }, [width, height, mask]);
  return <>
    {fault?.mask === mask && <div className="region-outline-error" role="alert">{regionError(fault.error)}</div>}
    <Projected host={host} bounds={fullBounds(host.doc)} className={preview ? "region-ghost" : "region-selection"}
      label={t(preview ? "canvasRegion.hoverOutline" : "canvasRegion.selectionOutline")}>
      <canvas className="region-ants" aria-hidden ref={canvas} width={width} height={height} />
    </Projected>
  </>;
}

type SmartMatch = Awaited<ReturnType<typeof registeredMask>>;

function SmartSelect({ live, host, status, port, opted, working, setWorking, regionBusy, setObject, requireSelection, report }: {
  live: RefObject<Host>; host: Host; status: VisionStatus; port: VisionPort; opted: AddonProps["slots"];
  working: RefObject<boolean>; setWorking: (pending: boolean) => void;
  regionBusy: () => boolean; setObject: (mask: Blob | null) => void; requireSelection: () => void; report: (error: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const doc = host.doc;
  const source = doc.sourceWork;
  const viewport = host.viewport;
  const [match, setMatch] = useState<SmartMatch>(null);
  const [ghost, setGhost] = useState<Blob | null>(null);
  const [box, setBox] = useState<Bounds | null>(null);
  const [words, setWords] = useState("");
  const wordsHint = useId();
  // Match the API byte limit. BPE tokens do not correspond to characters.
  const wordsTooLong = useMemo(() => new TextEncoder().encode(words.trim()).length > 512, [words]);
  const [none, setNone] = useState(false);
  const [checking, setChecking] = useState(true);
  const [prepared, setPrepared] = useState<{ doc: Host["doc"]; input: string | null } | null>(null);
  const [low, setLow] = useState(0);
  const [high, setHigh] = useState(65535);
  const prompts = useRef<VisionAsk | null>(null);
  const owned = useRef<Selection | null>(null);
  const reporter = useRef(report);
  const [commit] = useState(visionRequests);
  const [hover] = useState(hoverRequests);
  const [mode, setMode] = useState<"replace" | "add" | "subtract">("replace");
  const [accepted, setAccepted] = useState<VisionAsk | null>(null);
  const usable = prepared?.doc === doc;
  const input = usable ? prepared?.input ?? null : null;
  const validDepth = Number.isInteger(low) && Number.isInteger(high) && low >= 0 && high <= 65535 && low <= high;
  useLayoutEffect(() => { reporter.current = report; }, [report]);
  const cancelRequests = useCallback(() => {
    hover.cancel();
    setGhost(null);
    commit.cancel();
    setWorking(false);
  }, [commit, hover, setWorking]);
  const selectionMask = host.selection?.mask;
  useLayoutEffect(() => {
    if (selectionMask !== owned.current?.mask) {
      prompts.current = null;
      cancelRequests();
    }
  }, [selectionMask, cancelRequests]);
  useLayoutEffect(() => {
    const unsubscribe = useCanvas.subscribe((current, previous) => {
      const before = previous.active ? previous.tabs[previous.active] : undefined;
      if (before?.doc !== doc || before.tool !== "smart") return;
      const after = current.active ? current.tabs[current.active] : undefined;
      if (!after || after.incarnation !== before.incarnation || after.doc !== doc || after.tool !== "smart" ||
          (after.selection?.mask !== before.selection?.mask && after.selection?.mask !== owned.current?.mask)) {
        cancelRequests();
      }
    });
    return () => { unsubscribe(); prompts.current = null; cancelRequests(); };
  }, [cancelRequests, doc]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const prepare = async (): Promise<string | null> => {
      const capture = live.current.captureComposite;
      if (!capture) {
        await verifySource(live.current, signal);
        return null;
      }
      try {
        await verifySource(live.current, signal);
        return null;
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== "source_changed") throw error;
      }
      const { png, checkCurrent } = await capture();
      signal.throwIfAborted();
      if (!png.size || png.type !== "image/png") throw new ApiError("result_invalid", "");
      const uploaded = await art.addInput(png, signal);
      signal.throwIfAborted();
      checkCurrent?.();
      requireSize(uploaded, doc);
      if (typeof uploaded.id !== "string" || !uploaded.id.trim()) throw new ApiError("result_invalid", "");
      return uploaded.id;
    };
    void prepare().then((sourceInput) => {
      if (!signal.aborted) { setPrepared({ doc, input: sourceInput }); setChecking(false); }
    }, (error: unknown) => {
      if (!signal.aborted) { reporter.current(error); setChecking(false); }
    });
    return () => controller.abort();
  }, [live, doc]);

  const apply = (answer: SmartMatch) => {
    setNone(!answer);
    setMatch(answer);
    setAccepted(answer ? prompts.current : null);
    if (!answer || !prompts.current) setMode("replace");
    setGhost(null);
    if (!answer) {
      prompts.current = null;
      owned.current = null;
      setObject(null);
    } else {
      const { selection } = answer;
      owned.current = selection;
      setObject(selection.mask);
      live.current.setSelection(selection);
    }
    setWorking(false);
  };
  const failed = (error: unknown) => {
    prompts.current = owned.current?.mask === live.current.selection?.mask ? accepted : null;
    setGhost(null);
    setWorking(false);
    reporter.current(error);
  };
  const run = (request: (signal: AbortSignal) => Promise<SmartMatch>, ask: VisionAsk | null = null) => {
    if (regionBusy() || working.current) return;
    if (!prompts.current) setMode("replace");
    prompts.current = ask;
    setWorking(true);
    requireSelection();
    hover.cancel();
    setGhost(null);
    setNone(false);
    reporter.current(null);
    void commit.run(request, apply, failed);
  };
  const actions = useRef({ run });
  useLayoutEffect(() => { actions.current = { run }; });

  useLayoutEffect(() => {
    if (!status.points || !source || !usable) return;
    let gesture: { id: number; at: Point; client: Point; shift: boolean; alt: boolean } | null = null;
    const point = (event: PointerEvent): Point => {
      const at = live.current.toDocument(event.clientX, event.clientY);
      return { x: Math.floor(at.x), y: Math.floor(at.y) };
    };
    const inside = ({ x, y }: Point) => x >= 0 && y >= 0 && x < doc.width && y < doc.height;
    const limit = ({ x, y }: Point) => ({ x: Math.max(0, Math.min(doc.width - 1, x)), y: Math.max(0, Math.min(doc.height - 1, y)) });
    const skip = (event: PointerEvent) => event.defaultPrevented || live.current.temporaryPan ||
      (event.target instanceof Element && event.target.closest("[data-region-ui]") !== null);
    const clearHover = () => {
      hover.cancel();
      setGhost(null);
    };
    const dragBounds = (event: PointerEvent) => !gesture ||
      Math.hypot(event.clientX - gesture.client.x, event.clientY - gesture.client.y) < 4
      ? undefined : boxBetween(gesture.at, limit(point(event)));
    const down = (event: PointerEvent) => {
      if (skip(event) || working.current || event.button !== 0 || gesture || !inside(point(event))) return;
      clearHover();
      viewport.setPointerCapture(event.pointerId);
      gesture = { id: event.pointerId, at: point(event), client: { x: event.clientX, y: event.clientY }, shift: event.shiftKey || (!event.altKey && mode === "add" && !!prompts.current),
        alt: event.altKey || (!event.shiftKey && mode === "subtract" && !!prompts.current) };
      event.preventDefault();
    };
    const move = (event: PointerEvent) => {
      if (gesture?.id === event.pointerId) {
        const bounds = dragBounds(event);
        if (bounds) setGhost(null);
        setBox(bounds ?? null);
        return;
      }
      if (!status.preview || !port.preview || event.pointerType === "touch") return;
      const at = point(event);
      if (gesture || skip(event) || working.current || event.buttons !== 0 || !inside(at) || live.current.selection) {
        clearHover();
        return;
      }
      const preview = port.preview;
      hover.schedule(at, (signal) => {
        const ask = smartPrompt(source, null, at, false, false);
        return preview(input ? { ...ask, source_input: input } : ask, signal);
      }, setGhost, (error) => {
        if (!(error instanceof ApiError && error.code === "vision_busy")) reporter.current(error);
      });
    };
    const up = (event: PointerEvent) => {
      if (!gesture || gesture.id !== event.pointerId) return;
      const { at, shift, alt } = gesture;
      const bounds = dragBounds(event);
      gesture = null;
      setBox(null);
      try {
        if (live.current.selection?.mask !== owned.current?.mask) prompts.current = null;
        const ask = smartPrompt(source, prompts.current, at, shift, alt, bounds);
        actions.current.run(async (signal) =>
          registeredMask(port, await port.select(input ? { ...ask, source_input: input } : ask, signal), doc, signal), ask);
      } catch (error) {
        reporter.current(error);
      }
    };
    const cancel = () => { clearHover(); gesture = null; setBox(null); };
    viewport.addEventListener("pointerdown", down);
    viewport.addEventListener("pointermove", move);
    viewport.addEventListener("pointerup", up);
    viewport.addEventListener("pointercancel", cancel);
    viewport.addEventListener("lostpointercapture", cancel);
    viewport.addEventListener("pointerleave", clearHover);
    return () => {
      clearHover();
      setBox(null);
      viewport.removeEventListener("pointerdown", down);
      viewport.removeEventListener("pointermove", move);
      viewport.removeEventListener("pointerup", up);
      viewport.removeEventListener("pointercancel", cancel);
      viewport.removeEventListener("lostpointercapture", cancel);
      viewport.removeEventListener("pointerleave", clearHover);
      if (gesture && viewport.hasPointerCapture(gesture.id)) viewport.releasePointerCapture(gesture.id);
    };
  }, [doc, hover, input, live, mode, port, source, status.points, status.preview, usable, viewport, working]);

  const selected = host.selection?.mask === match?.selection.mask ? match : null;
  const count = new Intl.NumberFormat(i18n.resolvedLanguage);
  return <>
    {status.text && createPortal(<p id={wordsHint} className="region-quiet" role={wordsTooLong ? "alert" : undefined}>
      {t(wordsTooLong ? "canvasRegion.findTooLong" : "canvasRegion.findHint")}
    </p>, opted.properties)}
    {createPortal(<div className="region-options" data-key-area="canvas" data-region-ui>
      {status.points && <div className="region-smart-modes" role="group" aria-label={t("canvasRegion.smartHint")}>
        <button type="button" aria-pressed={!selected || !accepted || mode === "replace"} title={t("canvasRegion.smartHint")}
          onClick={() => setMode("replace")}><MousePointer2 size={15} aria-hidden />{t("canvasRegion.pointBox")}</button>
        {selected && accepted && <>
          <button type="button" aria-pressed={mode === "add"} aria-label={t("canvasRegion.addPoint")}
            title={t("canvasRegion.addPoint")} onClick={() => setMode("add")}><Plus size={16} aria-hidden /></button>
          <button type="button" aria-pressed={mode === "subtract"} aria-label={t("canvasRegion.excludePoint")}
            title={t("canvasRegion.excludePoint")} onClick={() => setMode("subtract")}><Minus size={16} aria-hidden /></button>
        </>}
      </div>}
      {checking && <span role="status">{t("canvasRegion.checkingSource")}</span>}
      {status.text && <form onSubmit={(event) => {
        event.preventDefault();
        if (!usable || !source || !words.trim() || wordsTooLong) return;
        run(async (signal) => registeredMask(port, await port.text({ source_work: source, ...(input ? { source_input: input } : {}), text: words.trim() }, signal), doc, signal));
      }}>
        <input value={words} aria-describedby={wordsHint} aria-invalid={wordsTooLong || undefined}
          aria-label={t("canvasRegion.findWords")} placeholder={t("canvasRegion.findWords")}
          onChange={(event) => setWords(event.currentTarget.value)} />
        <PromptVoice value={words} onChange={setWords} label={t("canvasRegion.findWords")}
          fieldKey={JSON.stringify(["find-objects", doc.pid, doc.id, source])} />
        <button type="submit" disabled={!usable || !words.trim() || wordsTooLong}>{t("canvasRegion.find")}</button>
      </form>}
      {status.depth && <form onSubmit={(event) => {
        event.preventDefault();
        if (!source || !usable || !validDepth) return;
        run(async (signal) => {
          const answer = await port.depth({ source_work: source, pid: doc.pid }, signal);
          signal.throwIfAborted();
          requireSize(answer, doc);
          const values = await depthPixels(await port.input(answer.input_id, signal), doc);
          const mask = Uint8Array.from(values, (value) => value >= low && value <= high ? 255 : 0);
          const summary = summarizeMask(mask, doc);
          if (!summary) return null;
          return { selection: { ...summary, mask: await maskPng(doc, mask) }, instances: 0, boxes: [] };
        });
      }}>
        <label>{t("canvasRegion.depthNear")}<input type="number" min={0} max={65535} value={low} onChange={(event) => setLow(event.currentTarget.valueAsNumber)} /></label>
        <label>{t("canvasRegion.depthFar")}<input type="number" min={0} max={65535} value={high} onChange={(event) => setHigh(event.currentTarget.valueAsNumber)} /></label>
        <button type="submit" disabled={!usable || !validDepth}>{t("canvasRegion.depthSelect")}</button>
      </form>}
      {none && <span role="status">{t("canvasRegion.noInstances")}</span>}
      {!!selected?.instances && <span role="status">{t("canvasRegion.instances", { count: selected.instances, number: count.format(selected.instances) })}</span>}
    </div>, opted.options)}
    {createPortal(<>
      {selected && accepted?.points?.map(p => <Projected key={p.x + ":" + p.y} host={host}
        bounds={{ x: p.x, y: p.y, width: 1, height: 1 }} className="region-click"
        label={t(p.label === "positive" ? "canvasRegion.addPoint" : "canvasRegion.excludePoint")}>
        <span data-sign={p.label} aria-hidden>{p.label === "positive" ? <Plus size={12} /> : <Minus size={12} />}</span>
      </Projected>)}
      {status.points && usable && ghost && !host.selection && <MaskOutline host={host} mask={ghost} preview />}
      {selected?.boxes.map((item, i) => selected.boxes.length > 1 &&
        <Projected key={i} host={host} bounds={item} className="region-instance"
          label={t("canvasRegion.instance", { index: count.format(i + 1) })} />)}
      {status.points && usable && box && <Projected host={host} bounds={box} className="region-result-outline" label={t("canvasRegion.box")} />}
    </>, opted.viewport)}
  </>;
}

const emptyPercent = { left: "0", right: "0", top: "0", bottom: "0" };
type FrameMode = "pixels" | "percent" | "aspect";

function FrameControls({ host, slots, model }: { host: Host; slots: AddonProps["slots"]; model: ModelCard | undefined }) {
  const { t, i18n } = useTranslation();
  const aspects = useKept((state) => state.aspects);
  const formatText = t as unknown as (key: `canvasRegion.format.${FrameMode | "mode" | "invalid"}`) => string;
  const { doc } = host;
  const frame = doc.frame ?? fullBounds(doc);
  const extend = frameSides(doc, frame);
  const drag = useRef<{ id: number; start: Point; step: Point; margins: typeof extend } | null>(null);
  const setMargins = (margins: typeof extend) => {
    host.setFrame(sides.some((key) => margins[key] > 0) ? frameBounds(doc, margins) : null);
  };
  const [mode, setMode] = useState<FrameMode>("pixels");
  const [percent, setPercent] = useState(emptyPercent);
  const [aspect, setAspect] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [chosenRatio, setChosenRatio] = useState("");
  const [aspectError, setAspectError] = useState<{ frame: Bounds | null; model: ModelCard; ratio: string; error: unknown } | null>(null);
  const selectedRatio = aspects.some(({ ratio }) => ratio === chosenRatio) ? chosenRatio : "";
  if (aspectError && (aspectError.frame !== doc.frame || aspectError.model !== model || aspectError.ratio !== selectedRatio)) {
    setAspectError(null);
  }
  const applyFormat = () => {
    const insets = mode === "aspect" ? aspectInsets(doc, aspect) : percentInsets(doc, {
      left: parseFloat(percent.left), right: parseFloat(percent.right),
      top: parseFloat(percent.top), bottom: parseFloat(percent.bottom),
    });
    const next = insets && Object.values(insets).some((value) => value > 0) ? frameBounds(doc, insets) : null;
    if (!next || !model || !frameFits(next, model)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    host.setFrame(next);
  };
  const setSide = (side: (typeof sides)[number], raw: number) => {
    const max = Math.min(model?.size.max_side ?? MAX_FRAME_SIDE, MAX_FRAME_SIDE);
    const total = side === "left" || side === "right" ? frame.width : frame.height;
    const limit = max - (total - extend[side]);
    if (!Number.isInteger(raw) || raw < 0 || raw > Math.max(0, limit)) return;
    setMargins({ ...extend, [side]: raw });
  };
  const applyAspect = () => {
    if (!model || !selectedRatio) return;
    try {
      host.setFrame(frameForAspect(doc, selectedRatio, model));
      setInvalid(false);
      setAspectError(null);
    } catch (error) {
      setAspectError({ frame: doc.frame, model, ratio: selectedRatio, error });
    }
  };
  return <>
    {createPortal(<div className="region-options region-frame-options" data-key-area="canvas" data-region-ui>
      {host.captureComposite && <label>
        {formatText("canvasRegion.format.mode")}
        <select value={mode} onChange={(event) => {
          setMode(event.currentTarget.value as FrameMode);
          setInvalid(false);
        }}>
          <option value="pixels">{formatText("canvasRegion.format.pixels")}</option>
          <option value="percent">{formatText("canvasRegion.format.percent")}</option>
          <option value="aspect">{formatText("canvasRegion.format.aspect")}</option>
        </select>
      </label>}
      {host.captureComposite && mode !== "pixels" && <form noValidate onSubmit={(event) => {
        event.preventDefault();
        applyFormat();
      }}>
        {mode === "percent" ? sides.map((side) => <label key={side}>
          {t(`create.side.${side}`)}
          <input type="number" min={0} step="any" value={percent[side]} onChange={(event) => {
            setPercent({ ...percent, [side]: event.currentTarget.value });
            setInvalid(false);
          }} />
        </label>) : <label>
          {formatText("canvasRegion.format.aspect")}
          <input value={aspect} placeholder="1:1" onChange={(event) => {
            setAspect(event.currentTarget.value);
            setInvalid(false);
          }} />
        </label>}
        <button type="submit" disabled={!model}>{t("canvas.adjustment.apply")}</button>
        {invalid && <span role="alert">{formatText("canvasRegion.format.invalid")}</span>}
      </form>}
      <div role="group" aria-label={host.captureComposite ? formatText("canvasRegion.format.pixels") : t("canvasRegion.frame")}
        className="region-options region-margins">
        {sides.map((side) => <label key={side}>
          {t(`create.side.${side}`)}
          <input type="number" min={0} max={MAX_FRAME_SIDE} value={extend[side] || 0}
            onChange={(event) => setSide(side, event.currentTarget.valueAsNumber)} />
        </label>)}
      </div>
      {sides.filter(side => extend[side] > 0).length === 1 &&
        <ExtendContext source={{ width: doc.width, height: doc.height }} sides={extend} />}
      <output className="region-size">{t("canvasRegion.resultSize", {
        width: new Intl.NumberFormat(i18n.resolvedLanguage).format(frame.width),
        height: new Intl.NumberFormat(i18n.resolvedLanguage).format(frame.height),
      })}</output>
      {aspects.length > 0 && <>
        <select aria-label={t("create.form.aspects")} value={selectedRatio} disabled={!model}
          onChange={(event) => setChosenRatio(event.currentTarget.value)}>
          <option value="" disabled>{t("create.form.aspects")}</option>
          {aspects.map(({ name, ratio }) => <option key={ratio} value={ratio}>{name}</option>)}
        </select>
        <button type="button" disabled={!model || !selectedRatio} onClick={applyAspect}>
          {t("canvas.adjustment.apply")}
        </button>
        {aspectError && <span role="alert">{regionError(aspectError.error)}</span>}
      </>}
      <button type="button" onClick={() => {
        setPercent(emptyPercent);
        setAspect("");
        setInvalid(false);
        setChosenRatio("");
        setAspectError(null);
        host.setFrame(null);
      }}>{t("canvasRegion.reset")}</button>
    </div>, slots.options)}
    {doc.frame && createPortal(<Projected host={host} bounds={fullBounds(doc)} className="region-source-edge" label={t("canvasRegion.sourceEdge")} />, slots.viewport)}
    {createPortal(<Projected host={host} bounds={frame} className="region-frame" label={t("canvasRegion.frame")}>
      {sides.map((side) => <button key={side} type="button" data-region-ui data-key-area="canvas"
        className={`region-frame-handle ${side}`} aria-label={t(`create.side.${side}`)}
        data-boundary={!extend[side] || undefined}
        title={t("canvasRegion.dragEdge")}
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
          const x = event.clientX, y = event.clientY;
          // Freeze CSS zoom and canvas scale at press. Fit may change while the
          // pointer is moving, so don't subtract document points from different views.
          const origin = host.toDocument(x, y);
          const unit = host.toDocument(x + 1, y + 1);
          drag.current = {
            id: event.pointerId, start: { x, y }, margins: extend,
            step: { x: unit.x - origin.x, y: unit.y - origin.y },
          };
        }}
        onPointerMove={(event) => {
          if (drag.current?.id !== event.pointerId) return;
          const { start, margins, step } = drag.current;
          const dx = (event.clientX - start.x) * step.x;
          const dy = (event.clientY - start.y) * step.y;
          const delta = side === "left" ? -dx : side === "right" ? dx : side === "top" ? -dy : dy;
          const next = moveFrameEdge(doc, margins, side, model?.size, { drag: delta });
          if (next[side] !== extend[side]) setMargins(next);
        }}
        onPointerCancel={(event) => {
          if (drag.current?.id !== event.pointerId) return;
          setMargins(drag.current.margins);
          drag.current = null;
        }}
        onLostPointerCapture={(event) => { if (drag.current?.id === event.pointerId) drag.current = null; }}
        onKeyDown={(event) => {
          const outward = { left: "ArrowLeft", right: "ArrowRight", top: "ArrowUp", bottom: "ArrowDown" };
          const inward = { left: "ArrowRight", right: "ArrowLeft", top: "ArrowDown", bottom: "ArrowUp" };
          if (event.key !== outward[side] && event.key !== inward[side]) return;
          event.preventDefault();
          const nudge = event.key === outward[side] ? 1 : -1;
          event.stopPropagation();
          setMargins(moveFrameEdge(doc, extend, side, model?.size, { nudge }));
        }} />)}
    </Projected>, slots.viewport)}
  </>;
}

type RegionProps = Pick<AddonProps, "slots"> & { host: Host & { doc: Host["doc"] & Pick<CanvasDoc, "inputs"> } };
type SavedCoverage = { region: CanvasInputView; request: number } & (
  | { status: "ready"; png: Blob; mask: Uint8Array; summary: ReturnType<typeof summarizeMask> }
  | { status: "failed"; error: unknown }
);

export default function RegionTools({ host, slots }: RegionProps) {
  const key = JSON.stringify([host.doc.pid, host.doc.id, host.doc.sourceWork]);
  return <DocumentRegion key={key} docKey={key} host={host} slots={slots} />;
}

type Insertion = {
  before: Host["doc"]; item: Staged; id: string | null; observed: Host["doc"] | null; superseded: boolean;
};

function DocumentRegion({ host, slots, docKey }: RegionProps & { docKey: string }) {
  const { t } = useTranslation();
  useKeymap();
  const createModel = useCreate((state) => state.modelId);
  const state = useRegion((store) => store.documents[docKey] ?? initialState);
  const patch = useRegion((store) => store.patch);
  const read = () => useRegion.getState().documents[docKey] ?? initialState;
  const report = (error: unknown) => patch(docKey, { error });
  const cloudEdit = useCreate((s) => s.cloudEdit);
  const editors = useCreate((s) => s.cloudEditors);
  const models = cloudEdit && host.tool !== "frame"
    ? editors.map(({ card }) => card)
    : (state.cards ?? []).filter(card => card.place !== "cloud");
  const [visionStatus, setVisionStatus] = useState<VisionStatus | null>(null);
  const [visionError, setVisionError] = useState<unknown>(null);
  const [objectMask, setObjectMask] = useState<Blob | null>(null);
  const [smartPending, setSmartPending] = useState(false);
  const smartWorking = useRef(false);
  const setSmartWorking = useCallback((pending: boolean) => {
    smartWorking.current = pending;
    setSmartPending(pending);
  }, []);
  const [emptyMask, setEmptyMask] = useState<Blob | null>(null);
  const [savedCoverage, setSavedCoverage] = useState<SavedCoverage | null>(null);
  const [coverageRequest, setCoverageRequest] = useState(0);
  const [layerMaskSource, setLayerMaskSource] = useState<LayerMaskSource | null>(null);
  const [floatingBar, setFloatingBar] = useState(false);
  const docksBar = slots.results.classList.contains("cv-results-docked");
  const barDocked = docksBar && !floatingBar;
  // Escape the picture's overflow/stacking context, but keep the toolbar
  // inside the owning viewer's modal focus scope when present.
  const barMount = barDocked ? slots.results
    : slots.viewport.closest<HTMLElement>('[aria-modal="true"]') ?? slots.viewport.ownerDocument.body;
  const barElement = useRef<HTMLDivElement>(null);
  const focusDock = useRef(false);
  function toggleBarDock() {
    focusDock.current = true;
    setFloatingBar(value => !value);
  }
  useLayoutEffect(() => {
    if (!focusDock.current) return;
    focusDock.current = false;
    barElement.current?.querySelector<HTMLButtonElement>("[data-region-dock]")?.focus({ preventScroll: true });
  }, [barMount]);
  const [choice, setChoice] = useState<{ latest: string; id: string; preview: boolean; modelId?: string } | null>(null);
  const [acting, setActing] = useState(false);
  const [undo, setUndo] = useState<{ doc: Host["doc"]; id: string } | null>(null);
  const insertion = useRef<Insertion | null>(null);
  const live = useRef(host);
  const prompt = useRef<HTMLInputElement>(null);
  const lifetime = useRef<AbortController | null>(null);
  const preparing = useRef<AbortController | null>(null);
  const action = useRef<AbortController | null>(null);
  const focusBar = useRef(false);
  const draft = state.draft;
  const { doc } = host;
  const activeInput = doc.inputs?.find((input) => input.id === host.activeLayerId);
  const savedRegion = activeInput?.kind === "regionInput" ? activeInput : undefined;
  const framingComposite = host.tool === "frame";
  const region = host.tool === "frame" ? undefined : savedRegion;
  const registered = !!region && region.x === 0 && region.y === 0 &&
    region.meta.width === doc.width && region.meta.height === doc.height;
  const tooLarge = doc.width > MAX_FRAME_SIDE || doc.height > MAX_FRAME_SIDE || doc.width * doc.height > MAX_FRAME_PIXELS;
  const currentCoverage = region?.inputVisible && registered && !tooLarge &&
    savedCoverage?.region === region && savedCoverage.request === coverageRequest ? savedCoverage : null;
  const savedInput = currentCoverage?.status === "ready" ? currentCoverage : null;
  const coverageFailed = currentCoverage?.status === "failed" ? currentCoverage : null;
  const coveragePending = !!region?.inputVisible && registered && !tooLarge && !currentCoverage;
  const mainPrompt = useCreate((state) => framingComposite ? state.prompt : "");
  const words = framingComposite ? stripComments(mainPrompt).trim() : region ? region.meta.prompt : draft.words;
  const selection = region || framingComposite ? null : host.selection;
  const layerMask = selection || region || framingComposite ? null : layerMaskSource;
  const eligibleMaskSource = region || framingComposite ? null : activeLayerMaskSource(host);
  const maskSourceName = layerMask ? layerMaskName(host, layerMask) : undefined;
  const model = framingComposite
    ? models.find((card) => card.id === ((draft.frameModel ?? draft.model) || createModel))
    : inpaintChoice(models, createModel, draft.model);
  const source = doc.sourceWork;
  const frame = host.tool === "frame" ? doc.frame : null;
  const outside = frame !== null && Object.values(frameSides(doc, frame)).some((side) => side !== 0);
  const blank = doc.layers.every((layer) => !layer.visible || layer.opacity === 0);
  const kind = region ? "area" : blank || (selection && emptyMask === selection.mask) ? "empty" :
    layerMask ? "area" : !selection ? "whole" : selection.mask === objectMask ? "object" : "area";
  const selectedOperation = draft.operation === "extend" ? null : draft.operation;
  const operation = outside || framingComposite ? "extend"
    : effectiveOperation(selectedOperation ?? defaultOperation(kind, words, false), model, words);
  const needsSelection = !region && !outside && !framingComposite && !selection && !layerMask && state.requireSelection;
  const validArea = model ? areaForModel(draft.area, model) : draft.area;
  useLayoutEffect(() => {
    if (validArea !== draft.area) patch(docKey, { draft: { ...draft, area: validArea } });
  }, [draft, validArea, docKey, patch]);
  const area = savedInput?.summary
    ? { ...validArea, each_area: validArea.each_area && savedInput.summary.areas > 1 } : validArea;
  const reasonFor = (candidate: Operation): Reason | null => !source ? "sourceMissing" : needsSelection ? "needSelection" :
    framingComposite && !outside ? "frameInvalid" :
    region && (!region.inputVisible || !registered || coverageFailed || (savedInput && !savedInput.summary)) ? "needSelection" :
    !outside && (band(area) > MAX_BAND || (region && tooLarge) ||
      (area.each_area && savedInput?.summary && savedInput.summary.areas > 8)) ? "areaLimit" :
    candidate === "remove" && kind === "whole" ? "needSelection" :
    operationReason(candidate, model, words, outside, frame);
  const reason = reasonFor(operation);
  const busy = state.preparing || state.waiting !== null || acting;
  const smart = source && visionStatus && (visionStatus.points || visionStatus.text || visionStatus.depth) ? visionStatus : null;
  const change = (next: Partial<Draft>) => patch(docKey, { draft: { ...read().draft, ...next } });

  useEffect(() => useCanvas.subscribe((current, previous) => {
    const key = current.active;
    const tab = key ? current.tabs[key] : undefined;
    if (tab?.selection && tab.selection !== previous.tabs[tab.key]?.selection
      && tab.doc.id === doc.id && tab.doc.pid === doc.pid) setLayerMaskSource(null);
  }), [doc.id, doc.pid]);

  useLayoutEffect(() => {
    live.current = host;
    const pending = insertion.current;
    if (!pending || host.doc === pending.before) return;
    if (!pending.observed) pending.observed = host.doc;
    else if (pending.observed !== host.doc) pending.superseded = true;
    if (!pending.id) return;
    if (!pending.superseded && exactInsertion(pending.before, host.doc, pending.id, pending.item)) {
      const id = pending.id;
      queueMicrotask(() => {
        if (!lifetime.current?.signal.aborted && live.current.doc === host.doc) setUndo({ doc: host.doc, id });
      });
    }
    insertion.current = null;
  }, [host]);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      preparing.current?.abort();
      action.current?.abort();
    };
  }, []);
  const focusBarControl = useCallback(() => {
    (prompt.current ?? barElement.current?.querySelector<HTMLElement>(".region-model"))?.focus();
  }, []);
  useLayoutEffect(() => {
    if (prompt.current) prompt.current.readOnly = !!region;
    if (focusBar.current && !draft.collapsed) { focusBarControl(); focusBar.current = false; }
  }, [draft.collapsed, region, focusBarControl]);
  useLayoutEffect(() => {
    host.setBusy(busy);
    return () => host.setBusy(false);
  // The busy owner is this keyed document, not the lifetime of each Host view.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  const refresh = useRef<(() => void) | null>(null);
  useChanged(SETTINGS_CHANGED, () => refresh.current?.());
  useEffect(() => {
    let generation = 0;
    const load = () => {
      const mine = ++generation;
      void art.models().then((cards) => {
        if (mine === generation) patch(docKey, { cards });
      }, (error: unknown) => {
        if (mine === generation) patch(docKey, { error });
      });
    };
    refresh.current = load;
    load();
    window.addEventListener(SELECTION_CHANGED, load);
    return () => {
      generation++;
      window.removeEventListener(SELECTION_CHANGED, load);
      refresh.current = null;
      patch(docKey, { cards: undefined });
    };
  }, [docKey, patch]);
  useEffect(() => {
    if (!source) return;
    let pending: AbortController | undefined;
    const load = () => {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      void vision.status(controller.signal).then((status) => {
        if (controller.signal.aborted) return;
        setVisionStatus(status);
        setVisionError(null);
      }, (error: unknown) => {
        if (controller.signal.aborted) return;
        setVisionStatus(null);
        setVisionError(error);
      });
    };
    load();
    window.addEventListener(SETTINGS_CHANGED, load);
    return () => {
      pending?.abort();
      window.removeEventListener(SETTINGS_CHANGED, load);
    };
  }, [source]);
  useEffect(() => {
    const visible = doc.layers.filter((layer) => layer.visible && layer.opacity > 0);
    if (!selection || visible.length !== 1 || visible[0].x !== 0 || visible[0].y !== 0) return;
    let closed = false;
    void hasVisiblePixels(live.current, visible[0].id, selection.mask).then(found => {
      if (!closed && !found) setEmptyMask(selection.mask);
    }, (error: unknown) => {
      if (!closed) patch(docKey, { error });
    });
    return () => { closed = true; };
  }, [doc, docKey, patch, selection]);
  useEffect(() => {
    if (!region || !coveragePending) return;
    const size = { width: doc.width, height: doc.height };
    let closed = false;
    void live.current.layerPixels(region.id).then(async (png) => {
      if (closed) return;
      const mask = await maskCoverage(png, size);
      if (!closed) setSavedCoverage({ region, request: coverageRequest, status: "ready", png, mask, summary: summarizeMask(mask, size) });
    }).catch((error: unknown) => {
      if (!closed) setSavedCoverage({ region, request: coverageRequest, status: "failed", error });
    });
    return () => { closed = true; };
  }, [doc.width, doc.height, coveragePending, coverageRequest, region]);
  const ticket = state.waiting?.ticket;
  useEffect(() => {
    const pending = useRegion.getState().documents[docKey]?.waiting;
    if (!ticket || pending?.ticket !== ticket) return;
    const controller = new AbortController();
    void stageJob(docKey, pending, controller.signal);
    return () => controller.abort();
  }, [docKey, ticket]);

  const accepted = new Set(doc.layers.map((layer) => layer.meta.regionWork));
  // A legacy to_check work contains the source, not an edited image. Never
  // offer it for display, insertion or deletion as if it were a candidate.
  const candidates = state.staged.filter(item => item.status === "accepted" && item.source === source && item.id !== source);
  const latest = candidates.at(-1)?.id;
  const group = candidates.filter(item => !accepted.has(item.id));
  const selected = choice?.latest === latest ? choice : null;
  const chosen = group.findIndex(item => item.id === selected?.id);
  const currentIndex = chosen >= 0 ? chosen : Math.max(0, group.length - 1);
  const item = group[currentIndex] ?? null;
  const discardUndo = item ? state.discarding[item.id] : undefined;
  const available = item && !discardUndo ? item : null;
  const selectedForAccept = available;
  // A previous model's candidate stays in the results strip, but does not
  // obscure the source after a switch. It can still be previewed explicitly.
  const sameModel = available?.run?.kind !== "region" || available.run.options.model === model?.id;
  // Undo/checkout reopens a different revision without a pointer event.
  // Keep the candidate accessible in the strip, never overlay it automatically.
  const previewStamp = available?.sourceStamp ?? available?.run?.compositeStamp;
  const sameRevision = useCanvas(store => {
    if (!previewStamp) return true;
    const tab = store.active ? store.tabs[store.active] : undefined;
    return tab?.incarnation === previewStamp.incarnation && tab.generation === previewStamp.generation;
  });
  const preview = available && !state.waiting && !state.preparing &&
    (selected ? selected.id === available.id && selected.preview && (available.run?.kind !== "region" || selected.modelId === model?.id)
      : latest === available.id && sameModel && sameRevision) ? available : null;
  const choose = (position: number, visible = true) => {
    const next = group[position];
    if (next && latest) setChoice({ latest, id: next.id, preview: visible, modelId: model?.id });
  };
  // The preview is not a canvas layer. Never let it conceal subsequent edits.
  useEffect(() => {
    if (!preview || !latest) return;
    const viewport = host.viewport;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-region-ui]")) return;
      setChoice({ latest, id: preview.id, preview: false });
    };
    viewport.addEventListener("pointerdown", dismiss, true);
    return () => viewport.removeEventListener("pointerdown", dismiss, true);
  }, [host.viewport, latest, preview]);
  const undoNow = undo?.doc === doc ? undo : null;
  // Use the selected result, not the most recent request. After accepting the
  // last candidate, keep its mask available alongside Undo on the new layer.
  const maskItem = item ?? (undoNow && candidates.find(candidate =>
    candidate.id === doc.layers.find(layer => layer.id === undoNow.id)?.meta.regionWork));
  const showResults = group.length > 0 || state.preparing || !!state.waiting
    || state.stopping || state.cancelled || state.error != null || !!undoNow;

  const launch = async (
    getRun: (signal: AbortSignal, mask?: ReturnType<typeof watchLayerMask>) => Promise<Run>, sourceMask?: LayerMaskSource,
    savedRegionRun?: string | true,
  ) => {
    const current = read();
    if (smartWorking.current || current.preparing || current.waiting || action.current) return;
    const controller = new AbortController();
    const signal = controller.signal;
    preparing.current = controller;
    patch(docKey, { preparing: true, error: null, cancelled: false, last: null });
    let mask: ReturnType<typeof watchLayerMask> | undefined;
    let stopWatchingRegion: (() => void) | undefined;
    try {
      const sourceStamp = live.current.readCompositeStamp?.();
      if (sourceStamp === null) throw new ApiError("source_changed", "");
      if (typeof savedRegionRun === "string" && sourceStamp) {
        const check = (store: ReturnType<typeof useCanvas.getState>) => {
          const tab = store.active ? store.tabs[store.active] : undefined;
          if (tab?.incarnation !== sourceStamp.incarnation || tab.generation !== sourceStamp.generation ||
            tab.activeLayerId !== savedRegionRun || tab.tool === "frame") {
            controller.abort(new ApiError("source_changed", ""));
          }
        };
        stopWatchingRegion = useCanvas.subscribe(check);
        check(useCanvas.getState());
        signal.throwIfAborted();
      }
      if (sourceMask) mask = watchLayerMask(live.current, sourceMask, controller);
      const run = await getRun(signal, mask);
      signal.throwIfAborted();
      if (sourceStamp) {
        requireSourceStamp(sourceStamp, live.current.readCompositeStamp?.());
        if (run.compositeStamp) requireSourceStamp(sourceStamp, run.compositeStamp);
      }
      const remembered = { ...rememberRun(run, mask?.source), ...(savedRegionRun ? { savedRegion: true } : {}) };
      patch(docKey, { last: remembered });
      const ticket = await regionApi.launch(run, signal);
      patch(docKey, { waiting: { run: remembered, ticket, remaining: ticket.jobs, sourceStamp }, cancelled: false });
      if (signal.aborted && !lifetime.current?.signal.aborted) {
        patch(docKey, { stopping: true });
        await Promise.all(ticket.jobs.map(art.cancelJob));
      }
    } catch (error) {
      const stale = signal.reason instanceof ApiError && signal.reason.code === "source_changed";
      if (!signal.aborted || stale || read().stopping) patch(docKey, { error: stale ? signal.reason : error, stopping: false });
    } finally {
      stopWatchingRegion?.();
      mask?.dispose();
      if (preparing.current === controller) preparing.current = null;
      patch(docKey, { preparing: false });
    }
  };
  const run = () => {
    if (smartWorking.current || smartPending || reason || coveragePending || !model) return;
    const refineBacked = regionMethod(model.caps) === "img2img";
    const strength = refineBacked ? Math.min(draft.strength, model.caps.max_refine_strength ?? 1) : draft.strength;
    if (outside && frame) {
      const form = useCreate.getState();
      const options = { model: model.id, prompt: words, strength, extendContext: form.extendContext, ...extendControls(form, model) };
      void launch(async (signal) => {
        const run = await prepareRun({ ...host, selection: null }, "extend", options,
          area, frame, false, signal);
        const checkFrame = () => {
          const current = live.current;
          if (current.tool !== "frame" || current.doc.frame !== frame || (!run.compositeStamp && current.doc !== doc)) {
            throw new ApiError("source_changed", "");
          }
        };
        checkFrame();
        return { ...run, checkComposite: () => { checkFrame(); run.checkComposite?.(); } };
      });
      return;
    }
    if (region) {
      if (!savedInput?.summary) return;
      void launch(async (signal) => {
        const sourceStamp = live.current.readCompositeStamp?.();
        const checkRegion = () => {
          const current = live.current;
          const input = current.doc.inputs?.find((input) => input.id === region.id);
          if (current.activeLayerId !== region.id || current.tool === "frame" || input?.kind !== "regionInput" || !input.inputVisible ||
            (!sourceStamp && input !== region)) {
            throw new ApiError("source_changed", "");
          }
          if (sourceStamp) requireSourceStamp(sourceStamp, current.readCompositeStamp?.());
        };
        checkRegion();
        const run = await prepareRun({ ...host, selection: null }, operation, { model: model.id, prompt: words, strength, ...regionSampling(model, draft) },
          area, null, false, signal, async () => savedInput.mask);
        checkRegion();
        return { ...run, checkComposite: () => { checkRegion(); run.checkComposite?.(); } };
      }, undefined, region.id);
      return;
    }
    void launch(async (signal, mask) => {
      const run = await prepareRun(mask?.host ?? host, operation, { model: model.id, prompt: draft.words, strength, ...regionSampling(model, draft) },
        area, null, !read().requireSelection, signal, mask?.read);
      if (mask) return run;
      const checkSelection = () => {
        const current = live.current;
        if (current.doc !== doc || current.selection !== selection ||
          (current.tool === "frame" && current.captureComposite) ||
          current.doc.inputs?.some((input) => input.kind === "regionInput" && input.id === current.activeLayerId)) {
          throw new ApiError("source_changed", "");
        }
      };
      checkSelection();
      return { ...run, checkComposite: () => { checkSelection(); run.checkComposite?.(); } };
    }, layerMask ?? undefined);
  };
  const retry = (run: RepeatableRun | null, staged?: Staged) => {
    if (run && "layerMask" in run) {
      void launch((signal, mask) => {
        if (!mask) throw new ApiError("source_changed", "");
        return prepareRun(mask.host, run.operation, run.options, run.area, null, false, signal, mask.read);
      }, run.layerMask);
      return;
    }
    const savedRegionRun = run?.kind === "region" && "savedRegion" in run;
    void launch(async (signal) => {
      if (run?.kind === "extend") {
        requireSize(doc, run.size);
        const source = run.compositeStamp ? await captureRegionSource(host, signal, true)
          : { source_work: await verifySource(host, signal) };
        if (run.source_work !== source.source_work || live.current.doc !== doc) throw new ApiError("source_changed", "");
        return { ...run, ...source };
      }
      const inputs = host.captureComposite ? await captureRegionSource(host, signal)
        : { source_work: await verifySource(host, signal) };
      const source = inputs.source_work;
      if (run && (!staged || savedRegionRun)) {
        requireSize(doc, run.size);
        if (run.source_work !== source || ((!savedRegionRun || !("compositeStamp" in inputs)) && live.current.doc !== doc)) {
          throw new ApiError("source_changed", "");
        }
        return { ...run, ...inputs };
      }
      if (!staged || staged.source !== source) throw new ApiError("result_invalid", "");
      const work = await regionApi.work(staged.id);
      const { options, mask_input, area, point } = work.recipe;
      const operation = operations.find((value) => value === work.operation);
      if (work.parent?.work !== source || !options || !mask_input || !area || !operation) throw new ApiError("result_invalid", "");
      requireSize(work, doc);
      const mask = await vision.input(mask_input, signal);
      const summary = summarizeMask(await maskCoverage(mask, doc), doc);
      if (!summary) throw new ApiError("region_empty_selection", "");
      if (live.current.doc !== doc) throw new ApiError("source_changed", "");
      return { kind: "region", ...inputs, pid: doc.pid, size: staged.size, bounds: summary.bounds,
        mask: mask.slice(0, mask.size, "image/png"), options, operation, area, point: point ?? undefined };
    }, undefined, savedRegionRun || undefined);
  };
  const stop = () => {
    const { stopping, waiting } = read();
    if (stopping) return;
    if (!waiting) {
      preparing.current?.abort();
      patch(docKey, { cancelled: true });
      return;
    }
    patch(docKey, { stopping: true });
    void Promise.all(waiting.remaining.map(art.cancelJob)).catch((error: unknown) => patch(docKey, { stopping: false, error }));
  };
  const perform = async (update: (signal: AbortSignal) => Promise<void>) => {
    if (action.current || read().waiting || read().preparing) return;
    const controller = new AbortController();
    action.current = controller;
    setActing(true);
    report(null);
    try {
      await update(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) report(error);
    } finally {
      action.current = null;
      if (!controller.signal.aborted) setActing(false);
    }
  };
  const restoreMask = (staged: Staged) => {
    void perform(async (signal) => {
      const run = staged.run;
      requireSize(staged.size, doc);
      let mask: Blob;
      if (run?.kind === "region" && "mask" in run) {
        mask = run.mask;
      } else {
        // Historical results and layer-derived masks may lack a local blob.
        // Read the submitted input, not a layer that may since have moved.
        const work = await regionApi.work(staged.id);
        signal.throwIfAborted();
        if (work.id !== staged.id || work.parent?.work !== source || !work.recipe.mask_input) {
          throw new ApiError("result_invalid", "");
        }
        requireSize(work, doc);
        mask = await vision.input(work.recipe.mask_input, signal);
      }
      const summary = summarizeMask(await maskCoverage(mask, doc), doc);
      signal.throwIfAborted();
      if (!summary) throw new ApiError("region_empty_selection", "");
      const current = live.current;
      if (current.doc !== doc || current.selection !== host.selection || current.tool !== host.tool) {
        throw new ApiError("source_changed", "");
      }
      if (item) choose(currentIndex, false);
      setLayerMaskSource(null);
      setObjectMask(null);
      current.setSelection({ mask, ...summary });
      current.setTool("maskBrush");
    });
  };
  const accept = (hidden: boolean) => {
    if (!selectedForAccept || insertion.current || read().discarding[selectedForAccept.id]) return;
    void perform(async (signal) => {
      const pending: Insertion = { before: doc, item: selectedForAccept, id: null, observed: null, superseded: false };
      insertion.current = pending;
      try {
        const id = await insertResult(host, selectedForAccept, t("canvasRegion.layerName"), hidden, signal, () => live.current);
        signal.throwIfAborted();
        // Undo must reveal the original, not recreate an identical overlay.
        choose(currentIndex, false);
        const after = live.current.doc;
        if (after === doc) pending.id = id;
        else {
          if (!pending.superseded && pending.observed === after && exactInsertion(doc, after, id, selectedForAccept)) setUndo({ doc: after, id });
          insertion.current = null;
        }
      } catch (error) {
        insertion.current = null;
        // Never leave a failed insertion looking like an applied layer.
        // The candidate remains available in the strip for preview or retry.
        if (!signal.aborted) choose(currentIndex, false);
        if (error instanceof ArtError && error.code === "canvas_stale_action") throw new ApiError("source_changed", "");
        throw error;
      }
    });
  };
  const undoAccept = () => {
    if (!undoNow) return;
    void perform(async () => {
      if (live.current.doc !== undoNow.doc || !undoNow.doc.layers.some((layer) => layer.id === undoNow.id)) throw new ApiError("history_changed", "");
      await live.current.undoLastEdit();
      setUndo(null);
    });
  };
  const discard = () => {
    if (!available) return;
    const { id, source } = available;
    void perform(async (signal) => {
      const work = await regionApi.work(id);
      signal.throwIfAborted();
      if (work.id !== id || work.parent?.work !== source || id === source) throw new ApiError("result_invalid", "");
      const release = () => {
        const discarding = { ...read().discarding };
        delete discarding[id];
        patch(docKey, { discarding });
      };
      const restore = deferDiscard(id, source, () => {
        release();
        patch(docKey, { staged: read().staged.filter((candidate) => candidate.id !== id) });
      }, (error) => { release(); report(error); });
      patch(docKey, { discarding: { ...read().discarding, [id]: () => {
        if (!restore()) return false;
        release();
        return true;
      } } });
    });
  };

  const maskLayer = framingComposite ? undefined : doc.layers.find((layer) => layer.id === host.activeLayerId && layer.kind === "mask");
  const useMaskLayer = () => {
    if (!maskLayer) return;
    void perform(async (signal) => {
      if (maskLayer.x || maskLayer.y) throw new ApiError("region_size_mismatch", "");
      const mask = await host.layerPixels(maskLayer.id);
      const summary = summarizeMask(await maskCoverage(mask, doc), doc);
      signal.throwIfAborted();
      if (!summary) throw new ApiError("region_empty_selection", "");
      if (live.current.doc !== doc) throw new ApiError("source_changed", "");
      live.current.setSelection({ mask, ...summary });
    });
  };

  const keys = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useLayoutEffect(() => {
    keys.current = (event) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || isRecording() || isPaletteOpen()) return;
      const target = event.target;
      if (!(target instanceof Element) || target.closest("[data-key-area]")?.getAttribute("data-key-area") !== "canvas") return;
      const typing = (typingIn(target) && !(region && target === prompt.current)) || target instanceof HTMLSelectElement;
      if ((selection || layerMask) && pressed(event, "canvas-deselect") && (!typing || target === prompt.current)) {
        host.setSelection(null);
        setLayerMaskSource(null);
        setObjectMask(null);
        patch(docKey, { requireSelection: false });
      } else if (pressed(event, "canvas-run") && (!typing || target === prompt.current)) {
        run();
      } else if (pressed(event, "canvas-accept") && (target === prompt.current || !target.closest("button,input,select,textarea,[contenteditable]"))) {
        if (selectedForAccept) accept(false);
        else if (!item) run();
        else return;
      } else if (target === host.viewport && pressed(event, "canvas-bar-focus")) {
        if (draft.collapsed) { focusBar.current = true; change({ collapsed: false }); }
        else focusBarControl();
      } else if (!typing && smart && pressed(event, "tool-select-object")) {
        host.setTool("smart");
      } else if (!typing && pressed(event, "tool-frame")) {
        host.setTool("frame");
      } else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
  });
  useEffect(() => {
    const handle = (event: KeyboardEvent) => keys.current(event);
    // Window capture gives the eyedropper first refusal, even after a tool switch.
    document.addEventListener("keydown", handle, true);
    return () => document.removeEventListener("keydown", handle, true);
  }, []);

  const shown = state.waiting?.run.bounds ?? item?.bounds;
  return <>
    {createPortal(<div className="region-rail" data-key-area="canvas" role="group" aria-label={t("canvasRegion.bar")}>
      {smart && <button type="button" aria-label={t("canvasRegion.smart")}
        title={withKey(t("canvasRegion.smart"), "tool-select-object")} aria-pressed={host.tool === "smart"}
        onClick={() => host.setTool("smart")}><WandSparkles size={17} aria-hidden /></button>}
      <button type="button" aria-label={t("canvasRegion.frame")}
        title={withKey(t("canvasRegion.frame"), "tool-frame")} aria-pressed={host.tool === "frame"}
        onClick={() => host.setTool("frame")}><Crop size={17} aria-hidden /></button>
    </div>, slots.rail)}
    {smart && host.tool === "smart" && <SmartSelect key={`${smart.points}:${smart.text}:${smart.depth}`}
      live={live} host={host} status={smart} port={vision} opted={slots}
      working={smartWorking} setWorking={setSmartWorking}
      regionBusy={() => !!(read().preparing || read().waiting || action.current)}
      setObject={(mask) => {
        setObjectMask(mask);
        if (mask) patch(docKey, { requireSelection: false });
        else if (live.current.selection?.mask === objectMask) live.current.setSelection(null);
      }}
      requireSelection={() => patch(docKey, { requireSelection: true })} report={report} />}
    {host.tool === "frame" && <FrameControls host={host} slots={slots} model={model} />}
    {createPortal(<>
      {eligibleMaskSource && <button type="button" className="cr-chip cr-small" disabled={busy}
        aria-pressed={eligibleMaskSource.layerId === layerMask?.layerId && eligibleMaskSource.incarnation === layerMask.incarnation}
        onClick={() => {
          host.setSelection(null);
          setLayerMaskSource(eligibleMaskSource);
        }}>{t("canvasRegion.area.useLayerAlpha")}</button>}
      {layerMask && <>
        <p className="region-quiet" role="status">{maskSourceName === undefined ? t("canvasRegion.error.source_changed")
          : t("canvasRegion.area.layerAlphaActive", { name: maskSourceName })}</p>
        <button type="button" className="cr-chip cr-small" disabled={busy}
          onClick={() => setLayerMaskSource(null)}>{t("canvasRegion.area.clearLayerAlpha")}</button>
      </>}
      {coveragePending && <p role="status">{t("canvasRegion.stage.preparing")}</p>}
      {coverageFailed && <div className="region-results-line">
        <p role="alert">{regionError(coverageFailed.error)}</p>
        <button type="button" className="cr-chip cr-small" disabled={busy}
          onClick={() => setCoverageRequest((request) => request + 1)}>{t("canvasRegion.retry")}</button>
      </div>}
      {region && !registered && <p role="status">{t("canvasRegion.error.source_changed")}</p>}
      {savedInput && !savedInput.summary && <p role="status">{t("canvasRegion.error.region_empty_selection")}</p>}
      {(savedInput?.summary || selection || maskLayer || layerMask) && <MaskRegionPanel area={area}
        areas={savedInput?.summary?.areas ?? selection?.areas ?? 0}
        change={(area) => change({ area })} useLayer={maskLayer && !selection ? useMaskLayer : null} />}
      {visionError != null && <p className="region-quiet" role="status">{t("canvasRegion.visionUnavailable", { detail: regionError(visionError) })}</p>}
    </>, slots.properties)}
    {preview && createPortal(
      <Projected key={preview.id} host={host} bounds={preview.run?.kind === "extend" ? preview.bounds : fullBounds(preview.size)}
        className="region-candidate" label={t("canvasRegion.resultPreview")}>
        <img src={art.fileUrl(preview.id)} draggable={false} alt={t("canvasRegion.resultPreview")}
          onError={() => { choose(currentIndex, false); report(new ApiError("result_invalid", "")); }} />
      </Projected>, slots.viewport)}
    {(selection || region || savedInput || layerMask || outside || framingComposite || host.tool === "smart" || host.tool === "frame"
      || state.preparing || state.waiting || state.error != null || state.cancelled) && createPortal(<>
      {selection && <MaskOutline host={host} mask={selection.mask} preview={false} />}
      {savedInput?.summary && <MaskOutline host={host} mask={savedInput.png} preview={false} />}
      {shown && <Projected host={host} bounds={shown} className={state.waiting ? "region-result-outline region-working" : "region-result-outline"}
        label={t("canvasRegion.resultBounds")} />}
      {createPortal(<RegionBar box={barElement} host={host} docked={barDocked} toggleDock={docksBar ? toggleBarDock : null} savedPrompt={!!region} launching={state.preparing || !!state.waiting} reasonFor={reasonFor} anchor={outside ? frame : savedInput?.summary?.bounds ?? selection?.bounds ?? null}
        draft={region || framingComposite ? { ...draft, words } : draft}
        change={(next) => { if (!region || next.words === undefined) change(next); }}
        operation={operation} reason={reason} models={models} model={model} createModel={createModel} outside={outside} run={run}
        busy={busy || smartPending || coveragePending} prompt={prompt}
        chooseWhole={needsSelection ? () => patch(docKey, { requireSelection: false }) : null} />,
        barMount)}
    </>, slots.viewport)}
    {showResults && createPortal(<ResultStrip
      count={group.length} index={currentIndex} item={item}
      previewing={!!preview} togglePreview={() => choose(currentIndex, !preview)}
      navigate={choose} busy={busy} preparing={state.preparing} waiting={!!state.waiting} stopping={state.stopping}
      progress={state.progress} cancelled={state.cancelled} error={state.error} stop={stop}
      move={state.waiting?.ticket.task && state.progress?.type === "queued" ? () => {
        const id = read().waiting?.ticket.task;
        if (id) void art.taskMove(id, "top").catch(report);
      } : null}
      accept={selectedForAccept ? accept : null} discard={available ? discard : null}
      undoDiscard={discardUndo ? () => { discardUndo(); } : null} undoAccept={undoNow ? undoAccept : null}
      toLibrary={item && !discardUndo ? () => showInLibrary(item.id) : null}
      restoreMask={maskItem && !discardUndo && maskItem.run?.kind !== "extend" &&
        maskItem.size.width === doc.width && maskItem.size.height === doc.height
        ? () => restoreMask(maskItem) : null}
      retry={available ? () => retry(available.run, available) : null}
      retryLast={state.last ? () => retry(state.last) : null}
    />, slots.results)}
  </>;
}
