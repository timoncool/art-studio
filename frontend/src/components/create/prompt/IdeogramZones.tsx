import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronDown, ImagePlus, Images, Info, Loader2, Plus, Scan, Search, Trash2, Type, Upload, X } from "lucide-react";
import { art, type ModelCard, type PictureRef, type WorkSummary } from "../../../lib/art";
import { currentProjectVersion } from "../../projects/current";
import { useCreate } from "../createStore";
import { useSize } from "../form/hooks";
import { accepts } from "../form/size";
import { nearestAspect, type Slot } from "../sections/references/logic";
import { addStoredInput, addWork, replaceStoredInput, replaceWork, urlOf, useReferences } from "../sections/references/store";
import { adjust, draw, parseCaption, point, validBox, type Box, type Caption, type ElementSpec, type Handle, type Point } from "./zones";
import { useZonesTrigger, type ZonesWork } from "./zonesStore";
import "./zones.css";

type Drag = { start: Point; pointer: number; original?: Box; index: number; mode: Handle };
type Photo = { source: PictureRef; width: number; height: number };
type Focus = { index: number; tick: number };

const CORNERS = ["nw", "ne", "sw", "se"] as const;
const NEW_BOX: Box = [120, 120, 450, 450];
const place = ([top, left, bottom, right]: Box): CSSProperties => ({
  top: `${top / 10}%`, left: `${left / 10}%`, height: `${(bottom - top) / 10}%`, width: `${(right - left) / 10}%`,
});

export default function Zones({ model, value, apply }: { model: ModelCard; value: string; apply: (text: string) => void }) {
  const { t } = useTranslation();
  const ask = useZonesTrigger((state) => state.ask);
  const done = useZonesTrigger((state) => state.done);
  const [session, setSession] = useState<{ id: number; initial: string; work: ZonesWork | null } | null>(null);
  const serial = useRef(0);
  useEffect(() => {
    if (!ask) return;
    setSession({ id: ++serial.current, initial: useCreate.getState().prompt, work: ask.work });
    done(ask.id);
  }, [ask, done]);
  const open = () => setSession({ id: ++serial.current, initial: value, work: null });
  const finish = (text?: string) => {
    setSession(null);
    if (text !== undefined) apply(text);
  };
  return (
    <>
      <button type="button" className="cr-chip iz-launch" title={t("zones.title")} onClick={open}>
        <Scan size={16} />{t("zones.short")}
      </button>
      {session && createPortal(
        <Editor key={session.id} model={model} initial={session.initial} initialWork={session.work} finish={finish} />,
        document.body,
      )}
    </>
  );
}

function Editor({ model, initial, initialWork, finish }: { model: ModelCard; initial: string; initialWork: ZonesWork | null; finish: (text?: string) => void }) {
  const { t } = useTranslation();
  const modal = useRef<HTMLDialogElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const [original] = useState(() => parseCaption(initial));
  const [caption, setCaption] = useState<Caption | null>(original);
  const [selected, setSelected] = useState(-1);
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
  const drag = useRef<Drag | null>(null);
  const pop = useRef<HTMLDivElement>(null);
  const popBox = useRef<Box | null>(null);
  const refSlots = useReferences((state) => state.slots);
  const outputSize = useSize(model);
  const [photo, setPhoto] = useState<Photo | null>(() => {
    if (initialWork) return { source: { work: initialWork.id }, width: initialWork.width, height: initialWork.height };
    if (model.caps.references <= 0) return null;
    const slot = useReferences.getState().slots.find((one) => one.enabled);
    return slot ? { source: slot.source, width: slot.width, height: slot.height } : null;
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
  const attachedSlot = photo ? refSlots.find((slot) => slot.enabled && slot.source === photo.source) : undefined;
  const bgWidth = photo ? photo.width || attachedSlot?.width || 0 : 0;
  const bgHeight = photo ? photo.height || attachedSlot?.height || 0 : 0;
  const ratio = bgWidth > 0 && bgHeight > 0 ? bgWidth / bgHeight : outputSize ? outputSize.width / outputSize.height : 1;
  const missing = !layout ? -1 : elements.length === 0 ? -2 : elements.findIndex((element) => !element.desc.trim() || (element.type === "text" && !element.text?.trim()));

  const close = (text?: string) => {
    if (finished.current || busy === "save") return;
    finished.current = true;
    modal.current?.close();
    finish(text);
  };

  const reset = () => {
    setCaption({ high_level_description: "", compositional_deconstruction: { background: "", elements: [] } });
    setError(null);
  };

  const update = (patch: Partial<Caption["compositional_deconstruction"]>) => {
    if (caption && layout) setCaption({ ...caption, compositional_deconstruction: { ...layout, ...patch } });
  };
  const change = (patch: Partial<ElementSpec>, at = selected) =>
    update({ elements: elements.map((element, index) => (index === at ? { ...element, ...patch } : element)) });
  const focusZone = (index: number) => {
    setSelected(index);
    setFocus((now) => ({ index, tick: now.tick + 1 }));
  };
  const add = (bbox: Box) => {
    const at = elements.length;
    update({ elements: [...elements, { type: "obj", bbox, desc: "" }] });
    focusZone(at);
  };
  const removeAt = (index: number) => {
    const next = elements.filter((_, at) => at !== index);
    update({ elements: next });
    setSelected((now) => Math.min(now > index ? now - 1 : now, Math.max(0, next.length - 1)));
  };

  useEffect(() => {
    if (focus.index < 0 || focus.index !== selected) return;
    const frame = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focus, selected]);

  const placePop = useCallback(() => {
    const boardEl = board.current;
    const node = pop.current;
    const box = popBox.current;
    if (!boardEl || !node) return;
    if (!box) {
      node.style.left = "8px";
      node.style.top = "8px";
      node.style.bottom = "auto";
      return;
    }
    const rect = boardEl.getBoundingClientRect();
    const own = node.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;
    const [top, left, bottom, right] = box;
    const center = ((left + right) / 2000) * width;
    const x = Math.max(8, Math.min(center - own.width / 2, Math.max(8, width - own.width - 8)));
    const upper = (top / 1000) * height;
    const lower = (bottom / 1000) * height;
    let y: number;
    if (lower + 12 + own.height <= height - 8) y = lower + 12;
    else if (upper - 12 - own.height >= 8) y = upper - 12 - own.height;
    else y = Math.max(8, Math.min(lower - own.height - 8, Math.max(8, height - own.height - 8)));
    node.style.left = `${x}px`;
    node.style.top = `${y}px`;
    node.style.bottom = "auto";
  }, []);

  useLayoutEffect(() => {
    popBox.current = active?.bbox ?? null;
    placePop();
  });

  useEffect(() => {
    const boardEl = board.current;
    const observer = new ResizeObserver(placePop);
    if (boardEl) observer.observe(boardEl);
    window.addEventListener("resize", placePop);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", placePop);
    };
  }, [placePop]);

  const fitForm = (size: { width: number; height: number }) => {
    useCreate.getState().setForm({
      aspect: nearestAspect(size.width / size.height),
      exactSize: accepts(model.size, size) ? size : null,
    });
  };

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
    setGalleryState("loading");
    setGallery(true);
  };

  useEffect(() => {
    if (!gallery) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      setGalleryState("loading");
      art.works({ limit: 48, q: query.trim() || undefined }).then((page) => {
        if (!alive) return;
        setWorks(page.works);
        setGalleryState("ready");
      }).catch((problem) => {
        if (!alive) return;
        setGalleryDetail(problem instanceof Error ? problem.message : String(problem));
        setGalleryState("failed");
      });
    }, query.trim() ? 240 : 0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [gallery, query, galleryAsk]);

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
    drag.current = null;
    setGhost(undefined);
  };

  const onZoneKey = (event: ReactKeyboardEvent<HTMLDivElement>, index: number) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      removeAt(index);
      return;
    }
    if (event.key === "Enter") {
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

  const applyCaption = async () => {
    if (!caption || missing !== -1 || busy) return;
    if (!photo) {
      close(JSON.stringify(caption) === JSON.stringify(original) ? initial : JSON.stringify(caption));
      return;
    }
    setError(null);
    setBusy("save");
    try {
      fitForm({ width: photo.width, height: photo.height });
      const key = (source: PictureRef) => source.work ?? source.input ?? "";
      if (model.caps.references > 0 && !useReferences.getState().slots.some((slot) => slot.enabled && key(slot.source) === key(photo.source))) {
        const slot = await attachReference(photo);
        if (!slot) throw new Error(t("zones.refFailed"));
      }
      close(JSON.stringify(caption) === JSON.stringify(original) ? initial : JSON.stringify(caption));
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
      aria-label={t("zones.title")}
      onCancel={(event) => {
        event.preventDefault();
        if (gallery) setGallery(false);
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
        const target = event.target as HTMLElement;
        if (target.closest(".iz-pop input, .iz-pop textarea, .iz-scene input, .iz-scene textarea")) {
          event.preventDefault();
          event.stopPropagation();
          target.blur();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (gallery) setGallery(false);
        else close();
      }}
    >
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
      {sceneOpen && caption && !gallery && (
        <div className="iz-scene" role="group" aria-label={t("zones.sceneButton")}>
          <label className="iz-field">
            <span>{t("zones.scene")}</span>
            <textarea
              rows={2}
              value={caption.high_level_description ?? ""}
              placeholder={t("zones.sceneHint")}
              onChange={(event) => setCaption({ ...caption, high_level_description: event.target.value })}
            />
          </label>
          <label className="iz-field">
            <span>{t("zones.bg")}</span>
            <input
              value={layout?.background ?? ""}
              placeholder={t("zones.bgHint")}
              onChange={(event) => update({ background: event.target.value })}
            />
          </label>
        </div>
      )}

      <div className="iz-main">
        {gallery ? (
          <div className="iz-gallery">
            <div className="iz-gallery-head">
              <button type="button" className="cr-icon" aria-label={t("zones.back")} onClick={() => setGallery(false)}><ArrowLeft size={17} /></button>
              <label className="iz-search">
                <Search size={15} />
                <input
                  autoFocus
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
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
                <div className="iz-gallery-grid">
                  {works.map((work) => (
                    <button
                      key={work.id}
                      type="button"
                      className="iz-work"
                      title={work.prompt}
                      onClick={() => { setGallery(false); chooseWork({ id: work.id, width: work.width, height: work.height }); }}
                    >
                      <img src={art.thumbUrl(work.id, 320)} alt="" loading="lazy" draggable={false} />
                      <span className="mono">{work.width}×{work.height}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : invalid ? (
          <div className="iz-invalid">
            <p role="alert">{t("zones.invalid")}</p>
            <div className="iz-invalid-actions">
              <button type="button" className="cr-chip" onClick={() => close()}>{t("zones.cancel")}</button>
              <button type="button" className="iz-apply" onClick={reset}>{t("zones.reset")}</button>
            </div>
          </div>
        ) : caption && layout ? (
          <div className="iz-stage">
            <div
              ref={board}
              className="iz-board"
              style={{ aspectRatio: ratio, width: `min(100cqw, ${ratio * 100}cqh)` }}
              role="application"
              aria-label={t("zones.board")}
              onPointerDown={start}
              onPointerMove={(event) => move(event)}
              onPointerUp={(event) => move(event, true)}
              onPointerCancel={cancelDrag}
              onLostPointerCapture={cancelDrag}
            >
              {photoUrl && <img className="iz-photo" src={photoUrl} alt="" draggable={false} />}
              <span className="iz-grid" aria-hidden="true" />
              {photo && model.caps.references > 0 && <span className="iz-refpill"><ImagePlus size={13} />{t("zones.attachRef")}</span>}
              {elements.map((element, index) => element.bbox && (
                <div
                  key={index}
                  data-zone={index}
                  data-on={selected === index}
                  className="iz-box"
                  style={place(element.bbox)}
                  tabIndex={0}
                  role="button"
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
                    <button key={index} type="button" className="cr-chip cr-small" aria-pressed={selected === index} onClick={() => setSelected(index)}>
                      {index + 1} · {element.text || element.desc || t("zones.zone")}
                    </button>
                  ))}
                </div>
              )}
              {active && (
                <div ref={pop} className="iz-pop" style={{ left: 8, top: 8 }} role="group" aria-label={`${t("zones.zone")} ${selected + 1}`} onPointerDown={(event) => event.stopPropagation()}>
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
                  </div>
                  {active.type === "text" && (
                    <label className="iz-field">
                      <span>{t("zones.lettering")}</span>
                      <input value={active.text ?? ""} onChange={(event) => change({ text: event.target.value })} placeholder={t("zones.letteringHint")} />
                    </label>
                  )}
                  <label className="iz-field">
                    <span>{t("zones.desc")}</span>
                    <textarea
                      ref={field}
                      rows={2}
                      value={active.desc}
                      placeholder={t("zones.example")}
                      onChange={(event) => change({ desc: event.target.value })}
                      onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); field.current?.blur(); } }}
                    />
                  </label>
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
          </div>
        ) : null}
      </div>

      {!gallery && <footer className="iz-foot">
        <div className="iz-foot-left">
          {caption && (
            <button type="button" className="cr-chip cr-small" onClick={() => { add(NEW_BOX); setSceneOpen(false); }}>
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
          {caption && missing === -2 && <span className="iz-missing" role="status">{t("zones.needZone")}</span>}
          {caption && missing >= 0 && <span className="iz-missing" role="status">{t("zones.missing", { n: missing + 1 })}</span>}
          <button type="button" className="cr-chip cr-small" disabled={busy === "save"} onClick={() => close()}>{t("zones.cancel")}</button>
          {caption ? (
            <button
              type="button"
              className="iz-apply"
              disabled={missing !== -1 || busy !== null}
              onClick={() => void applyCaption()}
            >
              {t("zones.apply")}
            </button>
          ) : (
            <button type="button" className="iz-apply" onClick={reset}>{t("zones.reset")}</button>
          )}
        </div>
      </footer>}
    </dialog>
  );
}
