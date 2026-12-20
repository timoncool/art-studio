import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Copy, Crop, ImagePlus, AtSign, Ratio, X } from "lucide-react";
import { useSections } from "../../sections";
import { sectionEnabled } from "../../form/sectionSwitches";
import { useSize } from "../../form/hooks";
import { accepts } from "../../form/size";
import AccessoryDownloads from "../../../models/AccessoryDownloads";
import SketchReference from "./SketchReference";
import { PoseReference } from "../../../pose/PoseReference";
import type { ModelCard } from "../../../../lib/art";
import { addFiles, carriesPicture, copyTag, cropToForm, insertTag, takeDrop, takeSizeFrom, workDropSlot } from "./actions";
import { addVerdict, cropFrame, dragged, formatReferenceSize, limitOf, nudged, renderPlan, whole, type Detail, type Meaning, type Rect, type Slot } from "./logic";
import { move, remove, setCrop, setDetail, setLayout, setMeaning, toggle, urlOf, useReferences } from "./store";

const MEANINGS: Meaning[] = ["none", "composition", "object"];
const DETAILS: Detail[] = ["normal", "full"];
const KEY_SETTLE_MS = 600;

/** The picture with a frame the person draws by dragging; the frame is the part kept. */
function CropEditor({ slot, n }: { slot: Slot; n: number }) {
  const { t } = useTranslation();
  const { id, source } = slot;
  const [preview, setPreview] = useState<{ source: Slot["source"]; input: "pointer" | "keyboard"; rect: Rect } | null>(null);
  const gesture = useRef<{ pointerId: number; start: { x: number; y: number }; rect: Rect | null } | null>(null);
  const keyed = useRef<Rect | null>(null);
  const timer = useRef<number | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const at = (event: ReactPointerEvent) => {
    const box = frame.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return { x: 0, y: 0 };
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
  };
  const settle = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    const rect = keyed.current;
    keyed.current = null;
    if (rect) setCrop(id, rect, source);
  }, [id, source]);
  useLayoutEffect(() => () => {
    gesture.current = null;
    settle();
  }, [settle]);
  const reset = () => {
    gesture.current = null;
    settle();
    setPreview(null);
  };
  const cancel = (event: ReactPointerEvent) => {
    if (gesture.current?.pointerId !== event.pointerId) return;
    gesture.current = null;
    setPreview((current) => current?.input === "pointer" ? null : current);
  };
  const shown = (preview?.source === source ? preview.rect : null) ?? slot.crop ?? whole();
  return (
    <div className="cr-ref-crop">
      <p className="cr-muted">{t("create.refs.cropHint")}</p>
      <div
        ref={frame}
        className="cr-ref-frame"
        tabIndex={0}
        role="group"
        aria-label={t("create.refs.cropFrame", { n })}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          gesture.current = { pointerId: event.pointerId, start: at(event), rect: null };
          setPreview(null);
        }}
        onPointerMove={(event) => {
          const current = gesture.current;
          if (!current || current.pointerId !== event.pointerId) return;
          const rect = dragged(current.start, at(event));
          current.rect = rect;
          setPreview({ source, input: "pointer", rect });
        }}
        onPointerUp={(event) => {
          const current = gesture.current;
          if (!current || current.pointerId !== event.pointerId) return;
          cancel(event);
          if (current.rect) setCrop(id, current.rect, source);
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            reset();
            return;
          }
          const next = nudged(keyed.current ?? slot.crop ?? whole(), event.key, event.shiftKey);
          if (!next) {
            if (event.key.startsWith("Arrow")) event.preventDefault();
            return;
          }
          event.preventDefault();
          keyed.current = next;
          setPreview({ source, input: "keyboard", rect: next });
          if (timer.current !== null) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => {
            settle();
            setPreview((current) => current?.input === "keyboard" ? null : current);
          }, KEY_SETTLE_MS);
        }}
        onBlur={reset}
      >
        <img src={urlOf(slot.source)} alt="" draggable={false} />
        <span className="cr-ref-box" style={{ left: `${shown.x * 100}%`, top: `${shown.y * 100}%`, width: `${shown.w * 100}%`, height: `${shown.h * 100}%` }} />
      </div>
      <div className="cr-ref-actions">
        <button type="button" className="cr-chip cr-small" onClick={() => cropToForm(slot)}>{t("create.refs.cropForm")}</button>
        <button type="button" className="cr-chip cr-small" disabled={slot.crop === null} onClick={() => setCrop(id, null, source)}>{t("create.refs.cropWhole")}</button>
      </div>
    </div>
  );
}

function Card({ slot, at, last, detail }: { slot: Slot; at: number; last: boolean; detail: Detail }) {
  const { t, i18n } = useTranslation();
  const [cropping, setCropping] = useState(false);
  const n = at + 1;
  const padded = slot.pad !== null || slot.layout !== undefined;
  const plan = (padded || slot.crop) && slot.sent.state === "ready" ? renderPlan(slot, detail) : null;
  const preview = plan?.kind === "render" && slot.sent.state === "ready" ? slot.sent.ref : null;
  const size = plan?.kind === "render" ? plan.out : slot;
  const framed = slot.crop ? cropFrame(slot.crop, slot.width, slot.height) : null;
  return (
    <li className={`cr-ref${slot.enabled ? "" : " off"}`} data-reference-slot={slot.id}>
      <div className="cr-ref-main">
        <span className="cr-ref-thumb">
          {preview
            ? <img src={urlOf(preview)} className="object-contain!" alt="" draggable={false} />
            : <img src={urlOf(slot.source)} className={framed ? "cropped" : undefined} style={framed ?? undefined} alt="" draggable={false} />}
          <b className="mono">{n}</b>
        </span>
        <div className="cr-ref-info">
          <div className="cr-ref-head">
            <b>{t("create.refs.slot", { n })}</b>
            <span className="cr-muted mono">{size.width > 0 ? formatReferenceSize(size, i18n.language) : ""}</span>
            <span className="cr-grow" />
            <button type="button" className={`cr-tg-btn`} role="switch" aria-checked={slot.enabled} aria-label={t(slot.enabled ? "create.refs.off" : "create.refs.on", { n })} onClick={() => toggle(slot.id)}>
              <span className={`cr-tg${slot.enabled ? " on" : ""}`} aria-hidden="true" />
            </button>
          </div>
          <span className="cr-seg" role="group" aria-label={t("create.refs.meaning.label")}>
            {MEANINGS.map((meaning) => (
              <button key={meaning} type="button" className={slot.meaning === meaning ? "on" : ""} aria-pressed={slot.meaning === meaning} onClick={() => setMeaning(slot.id, meaning)}>
                {t(`create.refs.meaning.${meaning}`)}
              </button>
            ))}
          </span>
          <div className="cr-ref-tools">
            <button type="button" className="cr-icon cr-small-icon" title={t("create.refs.crop", { n })} aria-label={t("create.refs.crop", { n })} aria-expanded={cropping} onClick={() => setCropping(!cropping)}><Crop size={16} /></button>
            <button type="button" className="cr-icon cr-small-icon" title={t("create.refs.useSize", { n })} aria-label={t("create.refs.useSize", { n })} onClick={() => takeSizeFrom(slot)}><Ratio size={16} /></button>
            <button type="button" className="cr-icon cr-small-icon" title={t("create.refs.copy", { n })} aria-label={t("create.refs.copy", { n })} onClick={() => void copyTag(n)}><Copy size={16} /></button>
            <button type="button" className="cr-icon cr-small-icon" title={t("create.refs.insert", { n })} aria-label={t("create.refs.insert", { n })} onClick={() => insertTag(n)}><AtSign size={16} /></button>
            <span className="cr-grow" />
            <button type="button" className="cr-icon cr-small-icon" title={t("create.refs.earlier")} aria-label={t("create.refs.earlier")} disabled={at === 0} onClick={() => move(slot.id, -1)}><ChevronUp size={16} /></button>
            <button type="button" className="cr-icon cr-small-icon" title={t("create.refs.later")} aria-label={t("create.refs.later")} disabled={last} onClick={() => move(slot.id, 1)}><ChevronDown size={16} /></button>
            <button type="button" className="cr-icon cr-small-icon" title={t("create.refs.remove", { n })} aria-label={t("create.refs.remove", { n })} onClick={() => remove(slot.id)}><X size={16} /></button>
          </div>
        </div>
      </div>
      {cropping && <CropEditor slot={slot} n={n} />}
      {slot.autoOff && !slot.enabled && <p className="cr-muted cr-ref-line">{t("create.refs.autoOff")}</p>}
      {slot.sent.state === "pending" && <p className="cr-muted cr-ref-line">{t("create.refs.preparing")}</p>}
      {padded && (
        <p className="cr-muted cr-ref-line">
          {t("create.refs.margins")}{" "}
          <button type="button" className="cr-link" onClick={() => setLayout(slot.id, undefined)}>{t("create.refs.marginsOff")}</button>
        </p>
      )}
    </li>
  );
}

/** The references of the request: numbered cards, in the order the model gets them. */
export default function Body({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const slots = useReferences((s) => s.slots);
  const detail = useReferences((s) => s.detail);
  const size = useSize(model);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const why = addVerdict(model, slots);
  const active = useSections((state) => sectionEnabled(state.switches, "references", model));
  const on = active ? slots.filter((slot) => slot.enabled).length : 0;
  return (
    <div
      className={`cr-refs${over ? " over" : ""}`}
      onDragOver={(event) => {
        if (!carriesPicture(event.dataTransfer)) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(event) => {
        setOver(false);
        if (!carriesPicture(event.dataTransfer)) return;
        event.preventDefault();
        const slotId = workDropSlot(event.target, event.dataTransfer);
        if (slotId !== undefined) event.stopPropagation();
        takeDrop(event.dataTransfer, slotId);
      }}
    >
      {model?.place === "local" && limitOf(model.caps) > 0 && model.model_parts?.reference_downloads && (
        <AccessoryDownloads owner={model.id} target="references" offers={model.model_parts.reference_downloads} />
      )}
      {size && model && <SketchReference size={size} disabled={why !== null || !accepts(model.size, size)} />}
      <PoseReference disabled={why !== null} add={addFiles} />
      <div className="cr-ref-bar">
        <button type="button" className="cr-chip cr-small" disabled={why !== null} title={why ? t(why.key, why.values ?? {}) : undefined} onClick={() => picker.current?.click()}><ImagePlus size={16} />{t("create.refs.add")}</button>
        <input
          ref={picker}
          type="file"
          accept="image/png,image/jpeg,image/webp,.jph,.jxl"
          multiple
          hidden
          aria-label={t("create.refs.add")}
          onChange={(event) => { void addFiles(Array.from(event.target.files ?? [])); event.target.value = ""; }}
        />
        <span className="cr-grow" />
        <span className="cr-seg" role="group" aria-label={t("create.refs.detail.label")} title={t("create.refs.detail.help")}>
          {DETAILS.map((one) => (
            <button key={one} type="button" className={detail === one ? "on" : ""} aria-pressed={detail === one} onClick={() => setDetail(one)}>{t(`create.refs.detail.${one}`)}</button>
          ))}
        </span>
      </div>
      <p className="cr-muted">{model && limitOf(model.caps) > 0 ? t("create.refs.limit.line", { on, limit: limitOf(model.caps) }) : t(why ? why.key : "create.refs.limit.nomodel", { ...(why && why.values) })}</p>
      {slots.length === 0 && <p className="cr-muted">{t("create.refs.empty")}</p>}
      <ol className="cr-ref-list">
        {slots.map((slot, at) => <Card key={slot.id} slot={slot} at={at} last={at === slots.length - 1} detail={detail} />)}
      </ol>
    </div>
  );
}
