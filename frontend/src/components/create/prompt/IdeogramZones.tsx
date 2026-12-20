import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronDown, ImagePlus, Images, Info, Loader2, Plus, Scan, Search, Trash2, Type, Upload, X } from "lucide-react";
import { art, type ModelCard, type PictureRef, type WorkSummary } from "../../../lib/art";
import { pageZoom } from "../../../lib/uiScale";
import { currentProjectVersion } from "../../projects/current";
import PromptVoice from "../../voice/PromptVoice";
import { useCreate } from "../createStore";
import { useSize } from "../form/hooks";
import { accepts } from "../form/size";
import { nearestAspect, type Slot } from "../sections/references/logic";
import { addStoredInput, addWork, replaceStoredInput, replaceWork, urlOf, useReferences } from "../sections/references/store";
import { adjust, cleanCaption, draw, emptyCaption, missingZoneField, parseCaption, point, promptPosition, validBox, type Box, type Caption, type ElementSpec, type Handle, type Point, type StyleDescription } from "./zones";
import { useZonesTrigger, type ZonesWork } from "./zonesStore";
import "./zones.css";

type Drag = { start: Point; pointer: number; original?: Box; index: number; mode: Handle };
type Photo = { source: PictureRef; width: number; height: number };
type Focus = { index: number; tick: number; text?: boolean };

const CORNERS = ["nw", "ne", "sw", "se"] as const;
const NEW_BOX: Box = [120, 120, 450, 450];
const place = ([top, left, bottom, right]: Box): CSSProperties => ({
  top: `${top / 10}%`, left: `${left / 10}%`, height: `${(bottom - top) / 10}%`, width: `${(right - left) / 10}%`,
});

function OptionalField({ label, value, placeholder, multiline, onChange, onRemove, voiceKey, disabled }: {
  voiceKey?: string;
  disabled?: boolean;
  label: string; value: string; placeholder?: string; multiline?: boolean; onChange: (value: string) => void; onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="iz-field iz-opt">
      <span>{label}</span>
      <div className="iz-opt-row">
        {multiline
          ? <textarea rows={1} value={value} placeholder={placeholder} aria-label={label} onChange={(event) => onChange(event.target.value)} />
          : <input value={value} placeholder={placeholder} aria-label={label} onChange={(event) => onChange(event.target.value)} />}
        {voiceKey && <PromptVoice fieldKey={voiceKey} label={label} value={value} onChange={onChange} disabled={disabled} />}
        <button type="button" className="cr-icon cr-small-icon" aria-label={t("zones.removeField")} title={t("zones.removeField")} onClick={onRemove}><X size={14} /></button>
      </div>
    </div>
  );
}

export default function Zones({ model, value, apply, showTrigger = true }: { showTrigger?: boolean; model: ModelCard; value: string; apply: (text: string) => void }) {
  const { t } = useTranslation();
  const ask = useZonesTrigger((state) => state.ask);
  const done = useZonesTrigger((state) => state.done);
  const openAsk = useZonesTrigger((state) => state.open);
  const doneOpen = useZonesTrigger((state) => state.doneOpen);
  const [session, setSession] = useState<{ id: number; initial: string; work: ZonesWork | null; focus?: number } | null>(null);
  const serial = useRef(0);
  useEffect(() => {
    if (!ask) return;
    setSession({ id: ++serial.current, initial: useCreate.getState().prompt, work: ask.work });
    done(ask.id);
  }, [ask, done]);
  useEffect(() => {
    if (!openAsk) return;
    setSession({ id: ++serial.current, initial: useCreate.getState().prompt, work: null, focus: openAsk.focus });
    doneOpen(openAsk.id);
  }, [openAsk, doneOpen]);
  const open = () => setSession({ id: ++serial.current, initial: value, work: null });
  const finish = (text?: string) => {
    setSession(null);
    if (text !== undefined) apply(text);
  };
  return (
    <>
      {showTrigger && <button type="button" className="cr-chip iz-launch" title={t("zones.title")} onClick={open}>
        <Scan size={16} />{t("zones.short")}
      </button>}
      {session && createPortal(
        <Editor key={session.id} model={model} initial={session.initial} initialWork={session.work} initialSelected={session.focus} finish={finish} />,
        document.body,
      )}
    </>
  );
}

function Editor({ model, initial, initialWork, initialSelected, finish }: { model: ModelCard; initial: string; initialWork: ZonesWork | null; initialSelected?: number; finish: (text?: string) => void }) {
  const { t } = useTranslation();
  const modal = useRef<HTMLDialogElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const lettering = useRef<HTMLInputElement>(null);
  const addZone = useRef<HTMLButtonElement>(null);
  const gapId = useId();
  const [attempted, setAttempted] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const [original] = useState(() => parseCaption(initial));
  const [caption, setCaption] = useState<Caption | null>(original);
  const [selected, setSelected] = useState(initialSelected ?? -1);
  const [ghost, setGhost] = useState<Box>();
  const [exact, setExact] = useState(false);
  const [sceneOpen, setSceneOpen] = useState(false);
  const [focus, setFocus] = useState<Focus>({ index: -1, tick: 0 });
  const [busy, setBusy] = useState<"file" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gallery, setGallery] = useState(false);
  const [query, setQuery] = useState("");
  const [works, setWorks] = useState<WorkSummary[] | null>(null);
  const [galleryState, setGalleryState] = useState<"loading" | "ready" | "failed">("ready");
  const [galleryDetail, setGalleryDetail] = useState("");
  const [galleryAsk, setGalleryAsk] = useState(0);
  const [galleryNext, setGalleryNext] = useState<number | null>(null);
  const galleryLifetime = useRef<AbortSignal | null>(null);
  const [galleryMore, setGalleryMore] = useState(false);
  const [galleryMoreError, setGalleryMoreError] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const pop = useRef<HTMLDivElement>(null);
  const popBox = useRef<Box | null>(null);
  const refSlots = useReferences((state) => state.slots);
  const outputSize = useSize(model);
  const [photo, setPhoto] = useState<Photo | null>(() => {
    if (initialWork) return { source: { work: initialWork.id }, width: initialWork.width, height: initialWork.height };
    if (model.caps.references <= 0) return null;
    const slot = useReferences.getState().slots.find((one) => one.enabled);
    return slot && slot.width > 0 && slot.height > 0 ? { source: slot.source, width: slot.width, height: slot.height } : null;
  });

  useLayoutEffect(() => {
    const dialog = modal.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, []);

  const layout = caption?.compositional_deconstruction;
  const elements = layout?.elements ?? [];
  const active = elements[selected];
  const voiceKey = `${gapId}:${model.id}`;
  // Removing a box can leave the same selected index pointing at its neighbour.
  const zoneKey = `${voiceKey}:${selected}:${elements.length}:${active?.type}`;
  const attachedSlot = photo ? refSlots.find((slot) => slot.enabled && slot.source === photo.source) : undefined;
  const bgWidth = photo ? photo.width || attachedSlot?.width || 0 : 0;
  const bgHeight = photo ? photo.height || attachedSlot?.height || 0 : 0;
  const ratio = bgWidth > 0 && bgHeight > 0 ? bgWidth / bgHeight : outputSize ? outputSize.width / outputSize.height : 1;
  const gap = missingZoneField(elements);
  const missing = !layout ? -1 : elements.length === 0 ? -2 : gap?.index ?? -1;

  const close = (text?: string) => {
    if (finished.current || busy === "save") return;
    finished.current = true;
    modal.current?.close();
    finish(text);
  };

  const reset = () => {
    setCaption(emptyCaption());
    setError(null);
  };

  const update = (patch: Partial<Caption["compositional_deconstruction"]>) => {
    if (caption && layout) setCaption({ ...caption, compositional_deconstruction: { ...layout, ...patch } });
  };
  const change = (patch: Partial<ElementSpec>, at = selected) =>
    update({ elements: elements.map((element, index) => (index === at ? { ...element, ...patch } : element)) });
  const focusZone = (index: number) => {
    setSelected(index);
    const text = elements[index]?.type === "text" && !elements[index].text?.trim();
    setFocus((now) => ({ index, tick: now.tick + 1, text }));
  };
  const add = (bbox: Box) => {
    const at = elements.length;
    update({ elements: [...elements, { type: "obj", bbox, desc: "" }] });
    focusZone(at);
  };
  const dismissPanel = () => {
    setSelected(-1);
    board.current?.focus({ preventScroll: true });
  };
  const removeAt = (index: number) => {
    const next = elements.filter((_, at) => at !== index);
    update({ elements: next });
    const at = Math.min(index, Math.max(0, next.length - 1));
    setSelected(next.length ? at : -1);
    requestAnimationFrame(() => {
      const target = board.current?.querySelector<HTMLElement>('[data-zone="' + at + '"], [data-unboxed="' + at + '"]');
      (target ?? modal.current?.querySelector<HTMLElement>(".iz-foot-left button"))?.focus();
    });
  };

  useEffect(() => {
    if (focus.index < 0 || focus.index !== selected) return;
    const frame = requestAnimationFrame(() => (focus.text ? lettering.current : field.current)?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focus, selected]);

  const placePop = useCallback(() => {
    const boardEl = board.current;
    const node = pop.current;
    const box = popBox.current;
    if (!boardEl || !node) return;
    const stage = boardEl.parentElement;
    if (!stage) return;
    const { x, y } = promptPosition(stage.getBoundingClientRect(), boardEl.getBoundingClientRect(), node.getBoundingClientRect(), box, pageZoom());
    node.style.left = `${x}px`;
    node.style.top = `${y}px`;
    node.style.bottom = "auto";
  }, []);

  useLayoutEffect(() => {
    popBox.current = active?.bbox ?? null;
    placePop();
  });

  const showPanel = !!active;
  useEffect(() => {
    const boardEl = board.current;
    const observer = new ResizeObserver(placePop);
    if (boardEl) observer.observe(boardEl);
    if (boardEl?.parentElement) observer.observe(boardEl.parentElement);
    if (pop.current) observer.observe(pop.current);
    window.addEventListener("resize", placePop);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", placePop);
    };
  }, [placePop, gallery, showPanel]);

  const fitForm = (size: { width: number; height: number }) => {
    if (size.width <= 0 || size.height <= 0) return;
    useCreate.getState().setForm({
      aspect: nearestAspect(size.width / size.height),
      exactSize: accepts(model.size, size) ? { width: size.width, height: size.height } : null,
    });
  };

  const matchesPhoto = (slot: Slot) => slot.enabled && photo !== null && slot.source.work === photo.source.work && slot.source.input === photo.source.input;
  const activeReference = refSlots.find(matchesPhoto) ?? refSlots.find((slot) => slot.enabled);
  const sameReference = !!activeReference && matchesPhoto(activeReference);
  const referenceNumber = activeReference ? refSlots.indexOf(activeReference) + 1 : refSlots.length + 1;

  const style = caption?.style_description;
  const setStyle = (patch: Partial<StyleDescription>) => {
    if (!caption) return;
    setCaption({ ...caption, style_description: { ...(caption.style_description ?? {}), ...patch } });
  };
  const removeStyle = (key: keyof StyleDescription) => {
    if (!caption) return;
    const next = { ...(caption.style_description ?? {}) };
    delete next[key];
    if (Object.keys(next).length === 0) {
      const { style_description: _removed, ...rest } = caption;
      void _removed;
      setCaption(rest as Caption);
    } else setCaption({ ...caption, style_description: next });
  };
  const optional = [
    { id: "aesthetics", label: t("zones.optAesthetics"), present: style?.aesthetics !== undefined, add: () => setStyle({ aesthetics: "" }) },
    { id: "lighting", label: t("zones.optLighting"), present: style?.lighting !== undefined, add: () => setStyle({ lighting: "" }) },
    { id: "photo", label: t("zones.optPhoto"), present: style?.photo !== undefined, add: () => setStyle({ photo: "" }) },
    { id: "medium", label: t("zones.optMedium"), present: style?.medium !== undefined, add: () => setStyle({ medium: "" }) },
    { id: "palette", label: t("zones.optPalette"), present: style?.color_palette !== undefined, add: () => setStyle({ color_palette: ["#FFFFFF"] }) },
    { id: "canvas", label: t("zones.optCanvas"), present: layout?.canvas !== undefined, add: () => update({ canvas: "" }) },
    { id: "layout", label: t("zones.optLayout"), present: layout?.layout !== undefined, add: () => update({ layout: "" }) },
  ];

  const attachReference = async (currentPhoto: Photo): Promise<Slot | null> => {
    const project = currentProjectVersion();
    const current = useReferences.getState().slots.find((slot) => slot.enabled);
    if (currentPhoto.source.work !== undefined) {
      return current ? replaceWork(current.id, currentPhoto.source.work, project) : addWork(currentPhoto.source.work, false);
    }
    const input = { id: currentPhoto.source.input ?? "", width: currentPhoto.width, height: currentPhoto.height };
    return current ? replaceStoredInput(current.id, input, project) : addStoredInput(input);
  };

  const chooseWork = (work: ZonesWork) => {
    setError(null);
    setPhoto({ source: { work: work.id }, width: work.width, height: work.height });
  };

  const chooseFile = async (file: File | undefined) => {
    if (!file || busy) return;
    if (!file.type.startsWith("image/") && !/\.(jph|jxl)$/i.test(file.name)) {
      setError(t("zones.notPicture"));
      return;
    }
    setError(null);
    setBusy("file");
    try {
      const input = await art.addInput(file);
      setPhoto({ source: { input: input.id }, width: input.width, height: input.height });
    } catch (problem) {
      setError(t("zones.uploadFailed", { detail: problem instanceof Error ? problem.message : String(problem) }));
    } finally {
      setBusy(null);
    }
  };

  const openGallery = () => {
    setError(null);
    setWorks(null);
    setGalleryNext(null);
    setGalleryMoreError(null);
    setGalleryMore(false);
    setGalleryState("loading");
    setGallery(true);
  };

  useEffect(() => {
    if (!gallery) return;
    const lifetime = new AbortController();
    galleryLifetime.current = lifetime.signal;
    const timer = window.setTimeout(() => {
      setGalleryState("loading");
      setWorks(null);
      setGalleryNext(null);
      setGalleryMoreError(null);
      art.works({ limit: 48, q: query.trim() || undefined }).then((page) => {
        if (lifetime.signal.aborted) return;
        setWorks(page.works);
        setGalleryNext(typeof page.next === "number" ? page.next : null);
        setGalleryState("ready");
      }).catch((problem) => {
        if (lifetime.signal.aborted) return;
        setGalleryDetail(problem instanceof Error ? problem.message : String(problem));
        setGalleryState("failed");
      });
    }, query.trim() ? 240 : 0);
    return () => {
      lifetime.abort();
      window.clearTimeout(timer);
    };
  }, [gallery, query, galleryAsk]);

  const loadMore = async () => {
    const lifetime = galleryLifetime.current;
    if (!lifetime || lifetime.aborted || galleryNext === null || galleryMore) return;
    setGalleryMore(true);
    setGalleryMoreError(null);
    try {
      const page = await art.works({ limit: 48, q: query.trim() || undefined, before: galleryNext });
      if (lifetime.aborted) return;
      setWorks((old) => {
        const seen = new Set((old ?? []).map((work) => work.id));
        return [...(old ?? []), ...page.works.filter((work) => !seen.has(work.id))];
      });
      setGalleryNext(typeof page.next === "number" ? page.next : null);
    } catch (problem) {
      if (lifetime.aborted) return;
      setGalleryMoreError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      if (!lifetime.aborted) setGalleryMore(false);
    }
  };

  const position = (event: ReactPointerEvent): Point => point(board.current!.getBoundingClientRect(), event.clientX, event.clientY);
  const start = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current || busy || !layout) return;
    const target = event.target as HTMLElement;
    const zone = target.closest<HTMLElement>("[data-zone]");
    const index = event.shiftKey || !zone ? -1 : Number(zone.dataset.zone);
    const mode = (target.dataset.handle ?? "move") as Handle;
    event.preventDefault();
    setSelected(index);
    drag.current = { start: position(event), pointer: event.pointerId, original: index >= 0 ? elements[index]?.bbox : undefined, index, mode };
    board.current?.setPointerCapture(event.pointerId);
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>, end = false) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const at = position(event);
    const rect = current.original ? adjust(current.original, current.mode, at[0] - current.start[0], at[1] - current.start[1]) : draw(current.start, at);
    if (current.original) {
      change({ bbox: rect }, current.index);
      if (end) {
        drag.current = null;
        if (current.mode === "move" && Math.abs(at[0] - current.start[0]) + Math.abs(at[1] - current.start[1]) < 5) {
          requestAnimationFrame(() => field.current?.focus());
        }
      }
      return;
    }
    if (!end) {
      setGhost(rect);
      return;
    }
    drag.current = null;
    setGhost(undefined);
    if (rect[2] - rect[0] >= 5 && rect[3] - rect[1] >= 5) add(rect);
  };
  const cancelDrag = () => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (current.original) change({ bbox: current.original }, current.index);
    setGhost(undefined);
  };

  const onZoneKey = (event: ReactKeyboardEvent<HTMLDivElement>, index: number) => {
    if (busy || event.target !== event.currentTarget) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      removeAt(index);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      focusZone(index);
      return;
    }
    const step = event.shiftKey ? 25 : 5;
    const moves: Record<string, [number, number]> = {
      ArrowUp: [-step, 0], ArrowDown: [step, 0], ArrowLeft: [0, -step], ArrowRight: [0, step],
    };
    const delta = moves[event.key];
    const bbox = elements[index]?.bbox;
    if (!delta || !bbox) return;
    event.preventDefault();
    change({ bbox: adjust(bbox, "move", delta[0], delta[1]) }, index);
  };

  const onCoord = (side: number, value: number) => {
    if (!active?.bbox || !Number.isInteger(value)) return false;
    const box: Box = [...active.bbox];
    box[side] = value;
    if (!validBox(box)) return false;
    change({ bbox: box });
    return true;
  };

  const captionText = () => {
    if (!caption) return initial;
    const built = cleanCaption(caption);
    const source = original ? cleanCaption(original) : null;
    return JSON.stringify(built) === JSON.stringify(source) ? initial : JSON.stringify(built);
  };

  const applyCaption = async () => {
    if (!caption || busy) return;
    if (missing !== -1) {
      setAttempted(true);
      if (gap) focusZone(gap.index);
      else addZone.current?.focus();
      return;
    }
    if (!photo) {
      close(captionText());
      return;
    }
    setError(null);
    setBusy("save");
    const project = currentProjectVersion();
    try {
      if (model.caps.references > 0 && !useReferences.getState().slots.some(matchesPhoto)) {
        const slot = await attachReference(photo);
        if (!modal.current?.open || finished.current) return;
        if (project !== currentProjectVersion() || model.id !== useCreate.getState().modelId) {
          setError(t("zones.refFailed"));
          setBusy(null);
          return;
        }
        if (!slot) {
          setError(t("zones.refFailed"));
          setBusy(null);
          return;
        }
      }
      if (!sameReference || initialWork) fitForm(photo);
      close(captionText());
    } catch (problem) {
      setError(t("zones.uploadFailed", { detail: problem instanceof Error ? problem.message : String(problem) }));
      setBusy(null);
    }
  };

  const photoUrl = photo ? urlOf(photo.source) : null;
  const invalid = original === null && caption === null;

  return (
    <dialog
      ref={modal}
      className="iz"
      aria-modal="true"
      aria-label={t("zones.title")}
      onCancel={(event) => {
        event.preventDefault();
        if (busy === "save") return;
        if (gallery) setGallery(false);
        else if (active) dismissPanel();
        else close();
      }}
      onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
      onDrop={(event) => {
        const file = event.dataTransfer.files?.[0];
        if (!file) return;
        event.preventDefault();
        void chooseFile(file);
      }}
      onKeyDownCapture={(event) => {
        if (event.key !== "Escape") return;
        if (busy === "save") { event.preventDefault(); event.stopPropagation(); return; }
        if (drag.current) {
          event.preventDefault();
          event.stopPropagation();
          cancelDrag();
          return;
        }
        const target = event.target as HTMLElement;
        if (target.closest(".iz-coords input")) return;
        if (target.closest(".iz-pop input, .iz-pop textarea, .iz-scene input, .iz-scene textarea")) {
          event.preventDefault();
          event.stopPropagation();
          if (target.closest(".iz-pop")) dismissPanel();
          else target.blur();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (gallery) setGallery(false);
        else if (active) dismissPanel();
        else close();
      }}
    >
      <p id="iz-help" className="iz-sr">{t("zones.help")}</p>
      <header className="iz-head">
        <div className="iz-title">
          <Scan size={18} />
          <strong>{t("zones.title")}</strong>
          <span className="iz-model">{model.name}</span>
        </div>
        {!gallery && caption && (
          <div className="iz-photo-actions">
            <input
              ref={picker}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,.jph,.jxl"
              hidden
              aria-label={t("zones.bgFile")}
              onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void chooseFile(file); }}
            />
            <button type="button" className="cr-chip cr-small" disabled={busy !== null} onClick={() => picker.current?.click()}>
              <Upload size={15} />{t("zones.bgFile")}
            </button>
            <button type="button" className="cr-chip cr-small" disabled={busy !== null} onClick={openGallery}>
              <Images size={15} />{t("zones.bgGallery")}
            </button>
          </div>
        )}
        <button type="button" className="cr-icon iz-close" disabled={busy === "save"} aria-label={t("zones.close")} onClick={() => close()}><X size={18} /></button>
      </header>

      {error && (
        <p className="iz-alert" role="alert">
          <span>{error}</span>
          <button type="button" className="cr-icon cr-small-icon" aria-label={t("zones.close")} onClick={() => setError(null)}><X size={14} /></button>
        </p>
      )}
      {photo && model.caps.references <= 0 && (
        <p className="iz-warn" role="note"><Info size={15} /><span>{t("zones.underlayOnly", { name: model.name })}</span></p>
      )}
      {photo && model.caps.references > 0 && activeReference && !sameReference && (
        <p className="iz-warn" role="note"><Info size={15} /><span>{t("zones.replaceRef", { n: referenceNumber })}</span></p>
      )}
      {sceneOpen && caption && !gallery && (
        <div className="iz-scene" inert={busy === "save"} role="group" aria-label={t("zones.sceneButton")}>
          <div className="iz-field">
            <div className="iz-field-head">
              <label htmlFor={gapId + "-scene"}>{t("zones.scene")}</label>
              <PromptVoice label={t("zones.scene")} value={caption.high_level_description ?? ""} fieldKey={voiceKey + ":scene"}
                disabled={busy !== null} onChange={next => setCaption({ ...caption, high_level_description: next })} />
            </div>
            <textarea
              id={gapId + "-scene"}
              rows={2}
              value={caption.high_level_description ?? ""}
              placeholder={t("zones.sceneHint")}
              onChange={(event) => setCaption({ ...caption, high_level_description: event.target.value })}
            />
          </div>
          <div className="iz-field">
            <div className="iz-field-head">
              <label htmlFor={gapId + "-bg"}>{t("zones.bg")}</label>
              <PromptVoice label={t("zones.bg")} value={layout?.background ?? ""} fieldKey={voiceKey + ":background"}
                disabled={busy !== null} onChange={next => update({ background: next })} />
            </div>
            <input
              id={gapId + "-bg"}
              value={layout?.background ?? ""}
              placeholder={t("zones.bgHint")}
              onChange={(event) => update({ background: event.target.value })}
            />
          </div>
          {optional.some((item) => !item.present) && (
            <div className="iz-opt-add">
              <span>{t("zones.addField")}</span>
              {optional.filter((item) => !item.present).map((item) => (
                <button key={item.id} type="button" className="cr-chip cr-small" onClick={item.add}>
                  <Plus size={13} />{item.label}
                </button>
              ))}
            </div>
          )}
          {optional.some((item) => item.present) && (
            <div className="iz-opt-grid">
              {style?.aesthetics !== undefined && <OptionalField voiceKey={voiceKey + ":Aesthetics"} disabled={busy !== null} label={t("zones.optAesthetics")} value={style.aesthetics ?? ""} onChange={(value) => setStyle({ aesthetics: value })} onRemove={() => removeStyle("aesthetics")} />}
              {style?.lighting !== undefined && <OptionalField voiceKey={voiceKey + ":Lighting"} disabled={busy !== null} label={t("zones.optLighting")} value={style.lighting ?? ""} onChange={(value) => setStyle({ lighting: value })} onRemove={() => removeStyle("lighting")} />}
              {style?.photo !== undefined && <OptionalField voiceKey={voiceKey + ":Photo"} disabled={busy !== null} label={t("zones.optPhoto")} value={style.photo ?? ""} onChange={(value) => setStyle({ photo: value })} onRemove={() => removeStyle("photo")} />}
              {style?.medium !== undefined && <OptionalField voiceKey={voiceKey + ":Medium"} disabled={busy !== null} label={t("zones.optMedium")} value={style.medium ?? ""} onChange={(value) => setStyle({ medium: value })} onRemove={() => removeStyle("medium")} />}
              {style?.color_palette !== undefined && (
                <OptionalField
                  label={t("zones.optPalette")}
                  value={style.color_palette.join(", ")}
                  placeholder={t("zones.paletteHint")}
                  onChange={(value) => setStyle({ color_palette: value.split(",").map((color) => color.trim()).filter(Boolean) })}
                  onRemove={() => removeStyle("color_palette")}
                />
              )}
              {layout?.canvas !== undefined && <OptionalField voiceKey={voiceKey + ":Canvas"} disabled={busy !== null} label={t("zones.optCanvas")} value={layout.canvas ?? ""} onChange={(value) => update({ canvas: value })} onRemove={() => update({ canvas: undefined })} multiline />}
              {layout?.layout !== undefined && <OptionalField voiceKey={voiceKey + ":Layout"} disabled={busy !== null} label={t("zones.optLayout")} value={layout.layout ?? ""} onChange={(value) => update({ layout: value })} onRemove={() => update({ layout: undefined })} multiline />}
            </div>
          )}
        </div>
      )}

      <div className="iz-main" inert={busy === "save"} aria-busy={busy !== null}>
        {gallery ? (
          <div className="iz-gallery">
            <div className="iz-gallery-head">
              <button type="button" className="cr-icon" aria-label={t("zones.back")} onClick={() => setGallery(false)}><ArrowLeft size={17} /></button>
              <label className="iz-search">
                <Search size={15} />
                <input
                  autoFocus
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setGalleryMore(false);
                    setGalleryState("loading");
                  }}
                  placeholder={t("zones.gallerySearch")}
                  aria-label={t("zones.gallerySearch")}
                />
              </label>
            </div>
            <div className="iz-gallery-body" aria-busy={galleryState === "loading"}>
              {galleryState === "loading" && <div className="iz-state"><Loader2 size={18} className="animate-spin" />{t("zones.loading")}</div>}
              {galleryState === "failed" && (
                <div className="iz-state" role="alert">
                  <span>{t("zones.galleryFailed", { detail: galleryDetail })}</span>
                  <button type="button" className="cr-chip cr-small" onClick={() => setGalleryAsk((value) => value + 1)}>{t("zones.retry")}</button>
                </div>
              )}
              {galleryState === "ready" && !works?.length && <div className="iz-state">{t("zones.galleryEmpty")}</div>}
              {galleryState === "ready" && !!works?.length && (
                <>
                  <div className="iz-gallery-grid">
                    {works.map((work) => (
                      <button
                        key={work.id}
                        type="button"
                        className="iz-work"
                        title={work.prompt}
                        aria-label={work.prompt ? `${work.prompt} — ${work.width}×${work.height}` : `${work.width}×${work.height}`}
                        onClick={() => { setGallery(false); chooseWork({ id: work.id, width: work.width, height: work.height }); }}
                      >
                        <img src={art.thumbUrl(work.id, 320)} alt="" loading="lazy" draggable={false} />
                        <span className="mono">{work.width}×{work.height}</span>
                      </button>
                    ))}
                  </div>
                  {galleryMoreError && (
                    <p className="iz-alert" role="alert">
                      <span>{t("zones.galleryFailed", { detail: galleryMoreError })}</span>
                      <button type="button" className="cr-chip cr-small" onClick={() => void loadMore()}>{t("zones.retry")}</button>
                    </p>
                  )}
                  {galleryNext !== null && (
                    <div className="iz-gallery-more">
                      <button type="button" className="cr-chip cr-small" disabled={galleryMore} onClick={() => void loadMore()}>
                        {galleryMore && <Loader2 size={14} className="animate-spin" />}{t("zones.galleryMore")}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        ) : invalid ? (
          <div className="iz-invalid">
            <p role="alert">{t("zones.invalid")}</p>
          </div>
        ) : caption && layout ? (
          <div className="iz-stage">
            <div
              ref={board}
              tabIndex={-1}
              className="iz-board"
              style={{ aspectRatio: ratio, width: `min(100cqw, ${ratio * 100}cqh)` }}
              role="group"
              aria-label={t("zones.board")}
              aria-describedby="iz-help"
              onPointerDown={start}
              onPointerMove={(event) => move(event)}
              onPointerUp={(event) => move(event, true)}
              onPointerCancel={cancelDrag}
              onLostPointerCapture={cancelDrag}
            >
              {photoUrl && <img className="iz-photo" src={photoUrl} alt="" draggable={false} />}
              <span className="iz-grid" aria-hidden="true" />
              {photo && model.caps.references > 0 && (!activeReference || sameReference) && (
                <span className="iz-refpill">
                  <ImagePlus size={13} />{sameReference ? t("zones.attachedRef", { n: referenceNumber }) : t("zones.attachRef", { n: referenceNumber })}
                </span>
              )}
              {elements.map((element, index) => element.bbox && (
                <div
                  key={index}
                  data-zone={index}
                  data-on={selected === index}
                  className="iz-box"
                  style={place(element.bbox)}
                  tabIndex={0}
                  role="button"
                  aria-pressed={selected === index}
                  onClick={(event) => { if (event.detail === 0) focusZone(index); }}
                  aria-label={`${t("zones.zone")} ${index + 1}: ${element.text || element.desc || t("zones.zone")}`}
                  onFocus={() => setSelected(index)}
                  onKeyDown={(event) => onZoneKey(event, index)}
                >
                  <span className="iz-tag" aria-hidden="true">
                    <b>{index + 1}</b>{element.type === "text" ? ` · ${element.text || t("zones.text")}` : ""}
                  </span>
                  {selected === index && CORNERS.map((corner) => <i key={corner} className={corner} data-handle={corner} aria-hidden="true" />)}
                </div>
              ))}
              {ghost && <div className="iz-ghost" style={place(ghost)} />}
              {elements.some((element) => !element.bbox) && (
                <div className="iz-unboxed" onPointerDown={(event) => event.stopPropagation()}>
                  {elements.map((element, index) => !element.bbox && (
                    <button key={index} data-unboxed={index} type="button" className="cr-chip cr-small" aria-pressed={selected === index} onClick={() => setSelected(index)}>
                      {index + 1} · {element.text || element.desc || t("zones.zone")}
                    </button>
                  ))}
                </div>
              )}
              {photo && !elements.length && <div className="iz-tip" aria-hidden="true">{t("zones.hintWithPhoto")}</div>}
              {!photo && !elements.length && (
                <div className="iz-empty">
                  <p>{t("zones.empty")}</p>
                  <div className="iz-empty-actions" onPointerDown={(event) => event.stopPropagation()}>
                    <button type="button" className="cr-chip" disabled={busy !== null} onClick={() => picker.current?.click()}><Upload size={16} />{t("zones.bgFile")}</button>
                    <button type="button" className="cr-chip" disabled={busy !== null} onClick={openGallery}><Images size={16} />{t("zones.bgGallery")}</button>
                  </div>
                </div>
              )}
              {busy && <div className="iz-busy" role="status"><Loader2 size={18} className="animate-spin" />{t(busy === "save" ? "zones.applying" : "zones.uploading")}</div>}
            </div>
            {active && (
              <div ref={pop} className="iz-pop" style={{ left: 8, top: 8 }} role="group" aria-label={`${t("zones.zone")} ${selected + 1}`}>
                <div className="iz-pop-head">
                  <div className="cr-seg" role="group" aria-label={t("zones.type")}>
                    {(["obj", "text"] as const).map((type) => (
                      <button
                        key={type}
                        type="button"
                        className={active.type === type ? "on" : ""}
                        aria-pressed={active.type === type}
                        onClick={() => change({ type, text: type === "text" ? active.text ?? "" : undefined })}
                      >
                        {t(type === "text" ? "zones.text" : "zones.obj")}
                      </button>
                    ))}
                  </div>
                  <button type="button" className="cr-icon cr-small-icon iz-del" aria-label={t("zones.remove")} title={t("zones.remove")} onClick={() => removeAt(selected)}>
                    <Trash2 size={15} />
                  </button>
                  <button type="button" className="cr-icon cr-small-icon" aria-label={t("zones.close")} title={t("zones.close")} onClick={dismissPanel}>
                    <X size={16} />
                  </button>
                </div>
                {active.type === "text" && (
                  <div className="iz-field">
                    <div className="iz-field-head">
                      <label htmlFor={gapId + "-lettering"}>{t("zones.lettering")}</label>
                      <PromptVoice label={t("zones.lettering")} fieldKey={zoneKey + ":lettering"} value={active.text ?? ""}
                        disabled={busy !== null} onChange={next => change({ text: next })} />
                    </div>
                    <input id={gapId + "-lettering"} ref={lettering} required
                      aria-invalid={attempted && !active.text?.trim() || undefined}
                      aria-describedby={gap?.index === selected && gap.field === "text" ? gapId : undefined}
                      value={active.text ?? ""} onChange={(event) => change({ text: event.target.value })} placeholder={t("zones.letteringHint")} />
                  </div>
                )}
                <div className="iz-field">
                  <div className="iz-field-head">
                    <label htmlFor={gapId + "-desc"}>{t("zones.desc")}</label>
                    <PromptVoice label={t("zones.desc")} fieldKey={zoneKey + ":desc"} value={active.desc}
                      disabled={busy !== null} onChange={next => change({ desc: next })} />
                  </div>
                  <textarea
                    id={gapId + "-desc"}
                    ref={field} required
                    aria-invalid={attempted && !active.desc.trim() || undefined}
                    aria-describedby={gap?.index === selected && gap.field === "desc" ? gapId : undefined}
                    rows={2}
                    value={active.desc}
                    placeholder={t("zones.example")}
                    onChange={(event) => change({ desc: event.target.value })}
                    onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.stopPropagation(); dismissPanel(); } }}
                  />
                </div>
                <div className="iz-exact">
                  {active.bbox ? (
                    <button type="button" className="iz-link" aria-expanded={exact} onClick={() => setExact((value) => !value)}>
                      <ChevronDown size={14} style={{ transform: exact ? "rotate(180deg)" : undefined }} />{t("zones.exact")}
                    </button>
                  ) : (
                    <button type="button" className="cr-chip cr-small" onClick={() => change({ bbox: NEW_BOX })}>{t("zones.addBox")}</button>
                  )}
                  {exact && active.bbox && (
                    <div className="iz-coords">
                      {(["top", "left", "bottom", "right"] as const).map((side, index) => (
                        <label key={side}>
                          {t(`zones.${side}`)}
                          <input
                            type="number"
                            min={0}
                            max={1000}
                            key={`${selected}:${index}:${active.bbox![index]}`}
                            defaultValue={active.bbox![index]}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") event.currentTarget.blur();
                              if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); event.currentTarget.value = String(active.bbox![index]); event.currentTarget.blur(); }
                            }}
                            onBlur={(event) => { if (!onCoord(index, event.target.valueAsNumber)) event.target.value = String(active.bbox![index]); }}
                          />
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>

      {!gallery && <footer className="iz-foot">
        <div className="iz-foot-left" inert={busy === "save"}>
          {caption && (
            <button type="button" ref={addZone} aria-describedby={missing === -2 ? gapId : undefined}
              className="cr-chip cr-small" onClick={() => { add(NEW_BOX); setSceneOpen(false); }}>
              <Plus size={15} />{t("zones.addZone")}
            </button>
          )}
          {caption && (
            <button type="button" className={`cr-chip cr-small${sceneOpen ? " on" : ""}`} aria-expanded={sceneOpen} aria-pressed={sceneOpen} onClick={() => setSceneOpen((value) => !value)}>
              <Type size={15} />{t("zones.sceneButton")}
            </button>
          )}
        </div>
        <div className="iz-foot-right">
          {caption && missing === -2 && <span id={gapId} className="iz-missing" role="status">{t("zones.needZone")}</span>}
          {caption && gap && <span id={gapId} role="status">
            <button type="button" className="iz-link iz-missing" onClick={() => { setGallery(false); focusZone(gap.index); }}>
              {t(gap.field === "text" ? "zones.missingText" : "zones.missing", { n: gap.index + 1 })}
            </button>
          </span>}
          <button type="button" className="cr-chip cr-small" disabled={busy === "save"} onClick={() => close()}>{t("zones.cancel")}</button>
          {caption ? (
            <button
              type="button"
              className="iz-apply"
              disabled={busy !== null}
              onClick={() => void applyCaption()}
            >
              {busy === "save" ? t("zones.applying") : t("zones.apply")}
            </button>
          ) : (
            <button type="button" className="iz-apply" onClick={reset}>{t("zones.reset")}</button>
          )}
        </div>
      </footer>}
    </dialog>
  );
}
