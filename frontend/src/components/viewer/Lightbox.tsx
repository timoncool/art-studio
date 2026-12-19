import { useCallback, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type Dispatch, type ReactNode, type Ref, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, Columns2, Copy, Expand, Film, Maximize, Maximize2, Minimize, PanelRight, Pause, Play, Repeat2, Sparkles, SquareDashedMousePointer, Image as ImageIcon, X, ZoomIn, ZoomOut } from "lucide-react";
import { TransformComponent, TransformWrapper, type ReactZoomPanPinchContentRef } from "react-zoom-pan-pinch";
import { art, type Work } from "../../lib/art";
import { useCommands } from "../../lib/commands";
import { LocalEscapeScope, useEscapeLayer } from "../../lib/escape";
import { keyLabel, useKeymap, withKey } from "../../lib/keyStore";
import { typingIn } from "../../lib/shortcuts";
import { openCanvasWork, useCanvasAvailability } from "../canvas/canvasStore";
import CanvasSession from "../canvas/CanvasSession";
import { useCanvasAnchors } from "../canvas/canvasAnchors";
import { currentProjectId, currentProjectVersion } from "../projects/current";
import { useProjects } from "../projects/projectStore";
import Compare, { type CompareOption } from "./Compare";
import Details from "./Details";
import ViewerControl, { type ControlSource } from "./ViewerControl";
import WorkDownload from "./WorkDownload";
import { nextSlideId, SLIDE_INTERVAL_MS } from "./slideshow";
import { useWork } from "./useWork";
import {
  centerOn, clampPan, fileOf, fitScale, isOriginalKey, keyAction, MAX_ZOOM, neighbours, nextZoom, ROOM, toggleTarget, wheelZoom, zoomAround,
  type KeyAction, type LightboxItem,
} from "./lightboxLogic";
import type { RecallPart } from "../create/createLogic";
import { isAdvancedUpscaleRecipe } from "../upscale/upscaleState";
import type { CompareMode } from "./viewerLogic";
import "./lightbox.css";
import "./slideshow.css";

type PictureApi = { zoomIn: () => void; zoomOut: () => void; fit: () => void; actual: () => void };
type PictureScale = { value: number; zoomed: boolean };
type Box = { w: number; h: number };
type ReplayStatus = { workId: string; projectId: string | null; queued: boolean | null };

const thumbOf = (item: LightboxItem) => item.remote?.thumb ?? art.thumbUrl(item.id, 192);

const DETAILS_OVERLAY = "(max-width: 1099px)";
const LINE_PIXELS = 33;
const PAGE_PIXELS = 800;

type PictureBoxes = { boxes?: { label: string; score: number; x: number; y: number; w: number; h: number }[]; space?: { width: number; height: number } };

function Picture({ item, setScale, ref, detector, editing = false }: {
  item: LightboxItem; setScale: Dispatch<SetStateAction<PictureScale>>; ref: Ref<PictureApi>; detector?: PictureBoxes; editing?: boolean;
}) {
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
    const observer = new ResizeObserver(() => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setRoom((previous) => previous?.w === w && previous.h === h ? previous : { w, h });
    });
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
  useImperativeHandle(ref, () => ({ zoomIn: () => step(1), zoomOut: () => step(-1), fit: () => toFit(150), actual: () => toActual() }));

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (editing) return;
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

  const align = useEffectEvent((previousFit: number) => {
    const v = view();
    if (!v) return;
    const scale = v.scale <= previousFit * 1.001 ? v.f : Math.max(v.scale, v.f);
    const x = clampPan(v.positionX, v.d.w * scale, v.r.w, ROOM.left, ROOM.right);
    const y = clampPan(v.positionY, v.d.h * scale, v.r.h, ROOM.top, ROOM.bottom);
    if (scale !== v.scale || x !== v.positionX || y !== v.positionY) {
      void v.api.setTransform(x, y, scale, 0);
    } else {
      onTransform(scale, v.f);
    }
  });
  const roomWidth = room?.w;
  const roomHeight = room?.h;
  const imageWidth = dims?.w;
  const imageHeight = dims?.h;
  useLayoutEffect(() => {
    align(lastFit.current);
    lastFit.current = fit;
  }, [fit, roomWidth, roomHeight, imageWidth, imageHeight]);

  const arrived = useCallback((img: HTMLImageElement) => {
    setLoaded(true);
    setNatural((was) => (was && was.w === img.naturalWidth && was.h === img.naturalHeight ? was : { w: img.naturalWidth, h: img.naturalHeight }));
  }, []);
  const listen = useCallback((img: HTMLImageElement | null) => {
    if (img && img.complete && img.naturalWidth > 0) arrived(img);
  }, [arrived]);

  function onTransform(scale: number, fittedScale: number) {
    const aboveFit = scale > fittedScale * 1.001;
    const value = Math.round(scale * 1000) / 1000;
    setScale((previous) => previous.value === value && previous.zoomed === aboveFit ? previous : { value, zoomed: aboveFit });
    setZoomed(aboveFit);
  }

  return (
    <div
      ref={area}
      className={`lx-area${zoomed ? " zoomed" : ""}`}
      onDoubleClick={(event) => {
        if (editing) return;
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
          panning={{ disabled: !zoomed || editing, velocityDisabled: true }}
          velocityAnimation={{ disabled: true }}
          zoomAnimation={{ size: 0 }}
          autoAlignment={{ animationTime: 0 }}
          onInit={(api) => onTransform(api.state.scale, fit)}
          onTransform={(_api, state) => onTransform(state.scale, live.current.fit)}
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
            {detector?.boxes && detector.boxes.length > 0 && detector.space && detector.space.width > 0 && detector.space.height > 0 && (
              <div className="lx-boxes" aria-hidden="true">
                {detector.boxes.map((box, index) => (
                  <div key={index} className="lx-box" style={{
                    left: `${(box.x / detector.space!.width) * 100}%`,
                    top: `${(box.y / detector.space!.height) * 100}%`,
                    width: `${(box.w / detector.space!.width) * 100}%`,
                    height: `${(box.h / detector.space!.height) * 100}%`,
                  }}>
                    <span>{box.label}</span>
                  </div>
                ))}
              </div>
            )}
          </TransformComponent>
        </TransformWrapper>
      ) : (
        <img ref={listen} className="lx-probe" src={fileOf(item)} referrerPolicy="no-referrer" alt="" onLoad={(event) => arrived(event.currentTarget)} onError={() => setFailed(true)} />
      )}
      {failed && <p className="lx-failed">{t("viewer.failed")}</p>}
    </div>
  );
}

/** The box of the picture in the viewer, where the editing surface sits: it follows the picture, it does not replace it. */
function ViewerSurface({ bind }: { bind: (element: HTMLElement | null) => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const attach = useCallback((element: HTMLDivElement | null) => {
    box.current = element;
    bind(element);
  }, [bind]);
  useLayoutEffect(() => {
    const element = box.current;
    const view = element?.parentElement;
    if (!element || !view) return;
    const image = view.querySelector<HTMLElement>(".lx-area img") ?? view.querySelector<HTMLElement>(".lx-area");
    if (!image) return;
    const place = () => {
      const outer = view.getBoundingClientRect();
      const inner = image.getBoundingClientRect();
      element.style.left = `${inner.left - outer.left}px`;
      element.style.top = `${inner.top - outer.top}px`;
      element.style.width = `${inner.width}px`;
      element.style.height = `${inner.height}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(view);
    observer.observe(image);
    return () => observer.disconnect();
  }, []);
  return <div ref={attach} className="lx-edit-surface" />;
}

function Filmstrip({ items, current, onPick }: { items: LightboxItem[]; current: string; onPick: (id: string) => void }) {  const { t } = useTranslation();
  const on = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    on.current?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [current]);
  return (
    <div className="lx-strip" onWheel={(event) => { event.currentTarget.scrollLeft += event.deltaY; }}>
      {items.map((one, number) => {
        const here = one.id === current;
        const label = t("viewer.goTo", { n: number + 1, total: items.length });
        const apart = number > 0 && (one.group ?? null) !== (items[number - 1].group ?? null);
        return (
          <button
            key={one.id}
            ref={here ? on : undefined}
            type="button"
            className={`lx-film${here ? " on" : ""}${apart ? " apart" : ""}`}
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

/** The next steps a place offers on a picture; a step the place cannot run is absent and shows its reason. */
export type ViewerSteps = {
  /** Runs the step; the key of the reason when it cannot, with the viewer left open. */
  upscale?: (item: LightboxItem) => ParseKeys | null;
  /** The reason the step cannot run on this picture now, null when it can; the button and the command show it. */
  upscaleWhy?: (item: LightboxItem) => ParseKeys | null;
  /** Repeats the settings; the key of the reason when it cannot, null when done. */
  repeat?: (work: Work, part: RecallPart) => Promise<ParseKeys | null>;
  replayUpscale?: (id: string, work: Work) => Promise<boolean>;
};

export type LightboxProps = {
  items: LightboxItem[];
  currentId: string;
  onChange: (id: string) => void;
  onClose: () => void;
  /** What the place that opened the viewer offers for the picture, shown at the foot of the parameters panel. */
  actions?: (item: LightboxItem) => ReactNode;
  /** The next steps of the header; without it the header is not shown. */
  steps?: ViewerSteps;
  /** Opens with the comparison on. */
  startCompare?: boolean;
  feedback?: ReactNode;
};

const REPEATS: { part: RecallPart; action: KeyAction; id: string; label: ParseKeys }[] = [
  { part: "all", action: "repeatAll", id: "viewer-repeat-all", label: "viewer.steps.repeatAll" },
  { part: "noSeed", action: "repeatNoSeed", id: "viewer-repeat-no-seed", label: "viewer.steps.repeatNoSeed" },
  { part: "prompt", action: "repeatPrompt", id: "viewer-repeat-prompt", label: "viewer.steps.repeatPrompt" },
  { part: "seed", action: "repeatSeed", id: "viewer-repeat-seed", label: "viewer.steps.repeatSeed" },
  { part: "size", action: "repeatSize", id: "viewer-repeat-size", label: "viewer.steps.repeatSize" },
];

export default function Lightbox({ items, currentId, onChange, onClose, actions, steps, startCompare = false, feedback }: LightboxProps) {
  const { t } = useTranslation();
  const index = items.findIndex((one) => one.id === currentId);
  const item = index >= 0 ? items[index] : undefined;
  const local = !!item?.id && !item.remote;
  const projectVersion = useSyncExternalStore(useProjects.subscribe, currentProjectVersion);
  const [control, setControl] = useState<ControlSource | null>(null);
  if (control && (!local || control.workId !== currentId || control.projectVersion !== projectVersion)) setControl(null);
  const canEdit = useCanvasAvailability(local);
  const [editing, setEditing] = useState(false);
  const { anchors, viewportRef, railRef, optionsRef, panelRef, resultsRef } = useCanvasAnchors();
  if (editing && !canEdit) setEditing(false);
  const missing = item === undefined;
  const root = useRef<HTMLDivElement>(null);
  const picture = useRef<PictureApi>(null);
  const parametersButton = useRef<HTMLButtonElement>(null);
  const compareButton = useRef<HTMLButtonElement>(null);
  const stripButton = useRef<HTMLButtonElement>(null);
  const slideshowButton = useRef<HTMLButtonElement>(null);
  const [narrow, setNarrow] = useState(() => window.matchMedia(DETAILS_OVERLAY).matches);
  const [widePanel, setWidePanel] = useState(true);
  const [dock, setDock] = useState<"left" | "right">("right");
  const [narrowPanel, setNarrowPanel] = useState(false);
  const panel = narrow ? narrowPanel : widePanel;
  const [full, setFull] = useState(false);
  const [scale, setScale] = useState<PictureScale>({ value: 1, zoomed: false });
  const [compare, setCompare] = useState(startCompare);
  const [mode, setMode] = useState<CompareMode>("curtain");
  const [chosen, setChosen] = useState<string | null>(null);
  const [strip, setStrip] = useState(true);
  const [holding, setHolding] = useState(false);
  const [say, setSay] = useState<string | null>(null);
  const replaying = useRef(false);
  const [replayStatus, setReplayStatus] = useState<ReplayStatus | null>(null);
  const replayPending = replayStatus !== null && replayStatus.queued === null;
  const [menu, setMenu] = useState(false);
  const [playingFrom, setPlayingFrom] = useState<string | null>(null);
  const menuBox = useRef<HTMLDivElement>(null);
  const repeatButton = useRef<HTMLButtonElement>(null);
  const { prev, next } = neighbours(index, items.length);
  const info = useWork(currentId, !!item?.remote);
  const parentId = info.work?.parent?.work ?? null;
  const slides = items.filter((one) => !one.remote);
  const showSlideshow = local && !compare && slides.length > 1;
  const slideAfter = showSlideshow && !menu ? nextSlideId(slides, currentId) : null;
  const playing = playingFrom === currentId && slideAfter !== null;
  if (playingFrom !== null && !playing) setPlayingFrom(null);

  const advanceSlideshow = useEffectEvent((id: string) => {
    if (document.hidden) {
      setPlayingFrom(null);
      return;
    }
    setPlayingFrom(id);
    onChange(id);
  });
  useLayoutEffect(() => {
    if (!playing || slideAfter === null) return;
    const pauseWhenHidden = () => {
      if (document.hidden) setPlayingFrom(null);
    };
    const timer = window.setTimeout(() => advanceSlideshow(slideAfter), SLIDE_INTERVAL_MS);
    document.addEventListener("visibilitychange", pauseWhenHidden);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", pauseWhenHidden);
    };
  }, [currentId, playing, slideAfter]);

  const options: CompareOption[] = [
    ...(parentId && parentId !== currentId ? [{ id: parentId, label: t("viewer.compare.parent") }] : []),
    ...items.flatMap((one, number) => (one.id === currentId || one.id === parentId ? [] : [{ id: one.id, label: t("viewer.goTo", { n: number + 1, total: items.length }) }])),
  ];
  const otherId = chosen && options.some((one) => one.id === chosen) ? chosen : (options[0]?.id ?? null);
  const listedOther = items.find((one) => one.id === otherId);
  const other: LightboxItem | null = otherId ? (listedOther ?? { id: otherId, prompt: "", width: 0, height: 0 }) : null;
  const compared = compare && local && listedOther && !listedOther.remote ? listedOther : undefined;
  const mates = item?.group ? items.filter((one) => one.group === item.group) : [];
  const variant = item ? { n: mates.findIndex((one) => one.id === item.id) + 1, total: mates.length } : null;

  useKeymap();
  const toggleFull = useCallback(() => {
    const el = root.current;
    if (!el) return;
    const done = document.fullscreenElement === el ? document.exitFullscreen() : el.requestFullscreen();
    done.catch((error: unknown) => console.warn("[lightbox] fullscreen:", error));
  }, []);
  useEscapeLayer(() => {
    setPlayingFrom(null);
    if (editing) {
      setEditing(false);
    } else if (document.fullscreenElement === root.current) toggleFull();
    else if (compare) {
      if (root.current?.querySelector(".lx-stage > .lx-cmp")?.contains(document.activeElement)) {
        compareButton.current?.focus({ preventScroll: true });
      }
      setCompare(false);
    } else onClose();
  }, !missing, true, root);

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

  function restorePanelFocus() {
    if (root.current?.querySelector(".lx-panel")?.contains(document.activeElement)) {
      parametersButton.current?.focus({ preventScroll: true });
    }
  }

  function setPanel(shown: boolean) {
    if (!shown) restorePanelFocus();
    if (narrow) setNarrowPanel(shown);
    else setWidePanel(shown);
  }

  function toggleStrip() {
    if (strip && root.current?.querySelector(".lx-strip")?.contains(document.activeElement)) {
      stripButton.current?.focus({ preventScroll: true });
    }
    setStrip((shown) => !shown);
  }

  const onPanelLayout = useEffectEvent((matches: boolean) => {
    if (matches || !widePanel) restorePanelFocus();
    setNarrowPanel(false);
    setNarrow(matches);
  });

  useEffect(() => {
    const query = window.matchMedia(DETAILS_OVERLAY);
    const sync = () => onPanelLayout(query.matches);
    query.addEventListener("change", sync);
    sync();
    return () => query.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    const sync = () => setFull(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  useEffect(() => {
    if (!say) return;
    const timer = window.setTimeout(() => setSay(null), 2500);
    return () => window.clearTimeout(timer);
  }, [say]);

  useEffect(() => {
    if (replayStatus?.queued == null) return;
    const timer = window.setTimeout(() => setReplayStatus(null), 2500);
    return () => window.clearTimeout(timer);
  }, [replayStatus]);

  useEffect(() => {
    if (!menu) return;
    const away = (event: MouseEvent) => { if (!menuBox.current?.contains(event.target as Node)) setMenu(false); };
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [menu]);

  useEffect(() => {
    let heldCode: string | null = null;
    const down = (event: KeyboardEvent) => {
      if (root.current?.querySelector("dialog[open][data-block-command-palette]")) return;
      if (!event.repeat && isOriginalKey(event) && !typingIn(event.target) && !(event.target instanceof HTMLSelectElement)) { event.preventDefault(); heldCode = event.code; setHolding(true); }
    };
    const up = (event: KeyboardEvent) => { if (event.code === heldCode) { heldCode = null; setHolding(false); } };
    const off = () => { heldCode = null; setHolding(false); };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", off);
    };
  }, []);

  const selectFrame = (id: string) => {
    setPlayingFrom(null);
    onChange(id);
  };
  const go = (to: number | null) => {
    if (to !== null) selectFrame(items[to].id);
  };
  const repeatWhy = t(info.error === null ? "viewer.steps.repeatWait" : "viewer.steps.repeatFailed");
  const repeat = async (part: RecallPart) => {
    setMenu(false);
    if (!steps?.repeat) return setSay(t("viewer.steps.cannotRepeat"));
    if (!info.work) return setSay(repeatWhy);
    const reason = await steps.repeat(info.work, part);
    setSay(t(reason ?? "viewer.steps.repeated"));
  };
  const replayWork = local && info.work?.id === currentId && isAdvancedUpscaleRecipe(info.work.recipe) ? info.work : null;
  const replay = async () => {
    if (!steps?.replayUpscale || !replayWork || replaying.current) return;
    const source = { workId: currentId, projectId: currentProjectId() };
    replaying.current = true;
    setSay(null);
    setReplayStatus({ ...source, queued: null });
    let queued: boolean | null = null;
    try {
      queued = await steps.replayUpscale(source.workId, replayWork);
    } finally {
      replaying.current = false;
      setReplayStatus(queued === null ? null : { ...source, queued });
    }
  };
  const upscaleWhy = item && steps?.upscaleWhy ? steps.upscaleWhy(item) : null;
  const editCanvas = () => {
    if (!item || !local) return;
    if (!canEdit) { setSay(t("canvas.unavailable")); return; }
    if (editing) { setEditing(false); return; }
    openCanvasWork(item.id);
    setSay(null);
    setEditing(true);
  };
  const upscale = () => {
    if (!item) return;
    if (!steps?.upscale) return setSay(t("viewer.steps.openInCreate"));
    const reason = upscaleWhy ?? steps.upscale(item);
    if (reason != null) setSay(t(reason));
    else onClose();
  };
  const openControl = () => {
    const lightbox = root.current;
    if (!item || !local || !steps || control || !lightbox) return;
    const focused = document.activeElement;
    if (menuBox.current?.contains(focused) && focused !== repeatButton.current) {
      repeatButton.current?.focus({ preventScroll: true });
    } else if (!lightbox.contains(focused)) {
      lightbox.focus({ preventScroll: true });
    }
    setHolding(false);
    setPlayingFrom(null);
    setMenu(false);
    setControl({ workId: item.id, projectId: currentProjectId(), projectVersion: currentProjectVersion() });
  };
  const openCompare = (to?: CompareMode) => {
    if (to) setMode(to);
    setCompare(to ? true : (on) => !on);
  };
  const onKey = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useLayoutEffect(() => {
    onKey.current = (event) => {
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (control || editing || event.defaultPrevented || typingIn(target) || target instanceof HTMLSelectElement) return;
      const action = keyAction(event);
      if (!action) return;
      if (action === "prev" || action === "next") {
        const modal = target?.closest('dialog[open], [aria-modal="true"]');
        if (modal && modal !== root.current) return;
      }
      if (action === "canvas" && (event.repeat || !local)) return;
      event.preventDefault();
      switch (action) {
        case "prev": go(prev); break;
        case "next": go(next); break;
        case "zoomIn": picture.current?.zoomIn(); break;
        case "zoomOut": picture.current?.zoomOut(); break;
        case "fit": picture.current?.fit(); break;
        case "actual": picture.current?.actual(); break;
        case "panel": setPanel(!panel); break;
        case "compare":
          if (!compare && document.activeElement === slideshowButton.current) compareButton.current?.focus();
          openCompare();
          break;
        case "strip": toggleStrip(); break;
        case "upscale": upscale(); break;
        case "canvas": editCanvas(); break;
        default: {
          const found = REPEATS.find((one) => one.action === action);
          if (found && steps?.repeat) void repeat(found.part);
        }
      }
    };
  });
  useEffect(() => {
    const handler = (event: KeyboardEvent) => onKey.current(event);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const canRepeat = !!steps?.repeat && !!info.work;
  useCommands("viewer", [
    { id: "viewer.compare", action: "viewer-compare", label: t("viewer.compare.toggle"), group: t("viewer.title"), run: () => openCompare() },
    ...(["curtain", "flicker", "difference"] as const).map((one) => ({ id: `viewer.compare.${one}`, label: t(`viewer.compare.${one}`), group: t("viewer.title"), run: () => openCompare(one) })),
    { id: "viewer.strip", action: "viewer-strip", label: t("viewer.strip.toggle"), group: t("viewer.title"), run: toggleStrip },
    { id: "viewer.panel", action: "viewer-panel", label: t("viewer.parameters"), group: t("viewer.title"), run: () => setPanel(!panel) },
    { id: "viewer.strip.show", action: "viewer-strip", label: t("keys.showPanel", { name: t("viewer.strip.toggle") }), group: t("viewer.title"), run: () => setStrip(true) },
    { id: "viewer.panel.show", action: "viewer-panel", label: t("keys.showPanel", { name: t("viewer.parameters") }), group: t("viewer.title"), run: () => setPanel(true) },
    { id: "viewer.upscale", action: "viewer-upscale", label: t("create.upscale"), group: t("viewer.title"), run: upscale, disabled: !steps?.upscale || !!upscaleWhy },
    { id: "viewer.canvas", action: "viewer-to-canvas", label: t("viewer.steps.editCanvas"), group: t("viewer.title"), run: editCanvas, disabled: !canEdit },
    { id: "viewer.control", label: t("viewer.steps.asControl"), group: t("viewer.title"), run: openControl, disabled: !local || !!control || !steps },
    ...REPEATS.map((one) => ({ id: `viewer.${one.action}`, action: one.id, label: t(one.label), group: t("viewer.title"), run: () => void repeat(one.part), disabled: !canRepeat })),
  ]);

  if (!item) return null;
  const scaleAction = scale.zoomed ? "viewer-fit" : "viewer-actual";
  const scaleLabel = t(`keys.action.${scaleAction}`);
  const slideshowLabel = t(playing ? "viewer.slideshow.pause" : "viewer.slideshow.start");
  const replayHere = local && replayStatus?.workId === currentId && replayStatus.projectId === currentProjectId();
  const announcement = replayHere
    ? t(replayStatus.queued === null ? "viewer.steps.replayUpscalePending"
      : replayStatus.queued ? "viewer.steps.replayUpscaleQueued" : "viewer.steps.replayUpscaleFailed")
    : say;
  const refuse = (reason: string) => (event: { preventDefault: () => void }) => { event.preventDefault(); setSay(reason); };
  return createPortal(
    <div ref={root} className={`lx-overlay${panel ? " with-panel" : ""}${!narrow && dock === "left" ? " lx-dock-left" : ""}`} role="dialog" aria-modal="true" aria-label={item.prompt || t("viewer.title")} tabIndex={-1}>
      <div className="lx-column">
        {feedback}
        <div className="lx-stage">
          {editing ? (
            <div className="lx-edit">
              <aside className="lx-edit-side" aria-label={t("canvas.title")}>
                <div className="lx-edit-tools" ref={railRef} />
                <div className="lx-edit-options" ref={optionsRef} />
                <div className="lx-edit-panel" ref={panelRef} />
                <div className="lx-edit-results" ref={resultsRef} />
              </aside>
              <div className="lx-edit-view">
                <Picture key={item.id} item={item} setScale={setScale} ref={picture} editing
                  detector={info.work?.id === item.id ? (() => {
                    const report = info.work.detector ?? info.work.metrics?.detector;
                    return report ? { boxes: report.boxes, space: report.box_space } : undefined;
                  })() : undefined} />
                <ViewerSurface bind={viewportRef} />
              </div>
            </div>
          ) : (
            <Picture key={item.id} item={item} setScale={setScale} ref={picture}
              detector={info.work?.id === item.id ? (() => {
                const report = info.work.detector ?? info.work.metrics?.detector;
                return report ? { boxes: report.boxes, space: report.box_space } : undefined;
              })() : undefined} />
          )}
          {editing && anchors && <CanvasSession anchors={anchors} owner="viewer" onDone={() => setEditing(false)} />}
          {!editing && compare && <Compare base={item} other={other} options={options} onOther={setChosen} mode={mode} onMode={setMode} onClose={() => setCompare(false)} />}
          {holding && (
            <div className="lx-original">
              {parentId ? <img src={art.fileUrl(parentId)} alt={t("viewer.original")} draggable={false} onError={() => setSay(t("viewer.originalFailed"))} /> : <p className="lx-cmp-empty">{t("viewer.noOriginal")}</p>}
            </div>
          )}
          {local && !editing && (
            <div className="lx-steps" role="toolbar" aria-label={t("viewer.steps.title")}>
              <button type="button" className="lx-step" aria-label={t("viewer.steps.editCanvas")} aria-disabled={!canEdit}
                title={canEdit ? withKey(t("viewer.steps.editCanvas"), "viewer-to-canvas") : t("canvas.unavailable")}
                onClick={editCanvas}><SquareDashedMousePointer size={16} /><span>{t("viewer.steps.editCanvas")}</span></button>
              {steps && <>
                <button type="button" className="lx-step" aria-label={t("create.upscale")} aria-disabled={!steps.upscale || !!upscaleWhy} title={upscaleWhy ? t(upscaleWhy) : steps.upscale ? withKey(t("create.upscale"), "viewer-upscale") : t("viewer.steps.openInCreate")} onClick={upscale}><Maximize2 size={16} /><span>{t("create.upscale")}</span></button>
                <button type="button" className="lx-step" aria-label={t("viewer.steps.asReference")} aria-disabled="true" title={t("viewer.steps.referenceSoon")} onClick={refuse(t("viewer.steps.referenceSoon"))}><ImageIcon size={16} /><span>{t("viewer.steps.asReference")}</span></button>
                <button type="button" className="lx-step" aria-haspopup="dialog" title={t("viewer.steps.asControl")} onClick={openControl}><Expand size={16} /><span>{t("viewer.steps.asControl")}</span></button>
                {steps.replayUpscale && replayWork && (
                  <button type="button" className="lx-step" aria-label={t("create.launch.repeatExactly")} aria-disabled={replayPending}
                    title={t("create.launch.repeatExactly")} onClick={() => void replay()}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") event.stopPropagation();
                    }}><Copy size={16} aria-hidden="true" /><span>{t("create.launch.repeatExactly")}</span></button>
                )}
                <div className="lx-menu-wrap" ref={menuBox}>
                  <button ref={repeatButton} type="button" className="lx-step" aria-label={t("viewer.steps.repeat")} aria-haspopup="menu" aria-expanded={menu} aria-disabled={!canRepeat} title={canRepeat ? t("viewer.steps.repeat") : repeatWhy} onClick={canRepeat ? () => setMenu((open) => !open) : refuse(repeatWhy)}><Repeat2 size={16} /><span>{t("viewer.steps.repeat")}</span></button>
                  {menu && (
                    <div className="lx-menu" role="menu">
                      {REPEATS.map((one) => (
                        <button key={one.part} type="button" role="menuitem" onClick={() => void repeat(one.part)}><Sparkles size={14} /><span>{t(one.label)}</span><kbd>{keyLabel(one.id)}</kbd></button>
                      ))}
                    </div>
                  )}
                </div>
              </>}
            </div>
          )}
          {(steps?.replayUpscale || announcement) && <p className={announcement ? "lx-say" : "sr-only"} role="status">{announcement}</p>}
          {!editing && <div className="lx-toolbar">
            {!item.remote && <LocalEscapeScope.Provider value={root}>
              <WorkDownload key={item.id} id={item.id} task={item.group} />
            </LocalEscapeScope.Provider>}
            <button type="button" className="lx-btn" title={withKey(t("viewer.zoomOut"), "viewer-zoom-out")} aria-label={t("viewer.zoomOut")} onClick={() => picture.current?.zoomOut()}><ZoomOut size={18} /></button>
            <button type="button" className="lx-btn lx-pct" title={withKey(scaleLabel, scaleAction)} aria-label={scaleLabel} onClick={() => scale.zoomed ? picture.current?.fit() : picture.current?.actual()}>{`${Math.round(scale.value * 100)}%`}</button>
            <button type="button" className="lx-btn" title={withKey(t("viewer.zoomIn"), "viewer-zoom-in")} aria-label={t("viewer.zoomIn")} onClick={() => picture.current?.zoomIn()}><ZoomIn size={18} /></button>
            <button ref={compareButton} type="button" className="lx-btn" title={withKey(t("viewer.compare.toggle"), "viewer-compare")} aria-label={t("viewer.compare.toggle")} aria-pressed={compare} onClick={() => openCompare()}><Columns2 size={18} /></button>
            <button ref={stripButton} type="button" className="lx-btn" title={withKey(t("viewer.strip.toggle"), "viewer-strip")} aria-label={t("viewer.strip.toggle")} aria-pressed={strip} onClick={toggleStrip}><Film size={18} /></button>
            {showSlideshow && (
              <button ref={slideshowButton} type="button" className="lx-btn lx-slideshow" title={slideshowLabel} aria-label={slideshowLabel}
                aria-disabled={slideAfter === null}
                onClick={() => {
                  if (slideAfter !== null && !document.hidden) setPlayingFrom(playing ? null : currentId);
                }}
              >{playing ? <Pause size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}</button>
            )}
            <button ref={parametersButton} type="button" className="lx-btn" title={withKey(t("viewer.parameters"), "viewer-panel")} aria-label={t("viewer.parameters")} aria-pressed={panel} onClick={() => setPanel(!panel)}><PanelRight size={18} /></button>
            <button type="button" className="lx-btn" title={withKey(full ? t("viewer.exitFullscreen") : t("viewer.fullscreen"), "fullscreen")} aria-label={full ? t("viewer.exitFullscreen") : t("viewer.fullscreen")} aria-pressed={full} onClick={toggleFull}>{full ? <Minimize size={18} /> : <Maximize size={18} />}</button>
            <button type="button" className="lx-btn" title={t("a11y.close")} aria-label={t("a11y.close")} onClick={onClose}><X size={18} /></button>
          </div>}
          {prev !== null && !editing && <button type="button" className="lx-nav lx-prev" title={withKey(t("viewer.previous"), "viewer-prev")} aria-label={t("viewer.previous")} onClick={() => go(prev)}><ChevronLeft size={26} /></button>}
          {next !== null && !editing && <button type="button" className="lx-nav lx-next" title={withKey(t("viewer.next"), "viewer-next")} aria-label={t("viewer.next")} onClick={() => go(next)}><ChevronRight size={26} /></button>}
        </div>
        {strip && !editing && items.length > 1 && <Filmstrip items={items} current={item.id} onPick={selectFrame} />}
      </div>
      {panel && <Details key={item.id} item={item} compared={compared} info={info} variant={variant} actions={actions}
        dockHandle={narrow ? undefined : {
          onDock: setDock,
          onDrop: (startX, endX) => {
            if (!root.current) return;
            const { left, width } = root.current.getBoundingClientRect();
            const midpoint = left + width / 2;
            if (startX >= midpoint && endX < midpoint) setDock("left");
            if (startX <= midpoint && endX > midpoint) setDock("right");
          },
        }}
      />}
      {control && <ViewerControl source={control} lightbox={root} onClose={() => setControl(null)} />}
    </div>,
    document.body,
  );
}
