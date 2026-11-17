import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Copy, Crop, ImagePlus, AtSign, Ratio, X } from "lucide-react";
import { addFiles, copyTag, insertTag, takeSizeFrom } from "./actions";
import { dragged, whole, type Detail, type Meaning, type Slot } from "./logic";
import { move, remove, setCrop, setDetail, setMeaning, setPad, toggle, urlOf, useReferences } from "./store";

const MEANINGS: Meaning[] = ["none", "composition", "object"];
const DETAILS: Detail[] = ["normal", "full"];

/** The picture with a frame the person draws by dragging; the frame is the part kept. */
function CropEditor({ slot }: { slot: Slot }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const at = (event: ReactPointerEvent) => {
    const box = frame.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return { x: 0, y: 0 };
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
  };
  const shown = draft ?? slot.crop ?? whole();
  return (
    <div className="cr-ref-crop">
      <p className="cr-muted">{t("create.refs.cropHint")}</p>
      <div
        ref={frame}
        className="cr-ref-frame"
        onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); start.current = at(event); setDraft(null); }}
        onPointerMove={(event) => { if (start.current) setDraft(dragged(start.current, at(event))); }}
        onPointerUp={() => {
          if (start.current && draft) setCrop(slot.id, draft);
          start.current = null;
          setDraft(null);
        }}
      >
        <img src={urlOf(slot.source)} alt="" draggable={false} />
        <span className="cr-ref-box" style={{ left: `${shown.x * 100}%`, top: `${shown.y * 100}%`, width: `${shown.w * 100}%`, height: `${shown.h * 100}%` }} />
      </div>
      <div className="cr-ref-actions">
        <button type="button" className="cr-chip cr-small" disabled={slot.crop === null} onClick={() => setCrop(slot.id, null)}>{t("create.refs.cropWhole")}</button>
      </div>
    </div>
  );
}

function Card({ slot, at, last }: { slot: Slot; at: number; last: boolean }) {
  const { t } = useTranslation();
  const [cropping, setCropping] = useState(false);
  const n = at + 1;
  return (
    <li className={`cr-ref${slot.enabled ? "" : " off"}`}>
      <div className="cr-ref-main">
        <span className="cr-ref-thumb">
          <img src={urlOf(slot.source)} alt="" draggable={false} style={slot.crop ? { objectPosition: `${slot.crop.x * 100}% ${slot.crop.y * 100}%` } : undefined} />
          <b className="mono">{n}</b>
        </span>
        <div className="cr-ref-info">
          <div className="cr-ref-head">
            <b>{t("create.refs.slot", { n })}</b>
            <span className="cr-muted mono">{slot.width > 0 ? `${slot.width} × ${slot.height}` : ""}</span>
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
      {cropping && <CropEditor slot={slot} />}
      {slot.sent.state === "pending" && <p className="cr-muted cr-ref-line">{t("create.refs.preparing")}</p>}
      {slot.pad !== null && (
        <p className="cr-muted cr-ref-line">
          {t("create.refs.margins")}{" "}
          <button type="button" className="cr-link" onClick={() => setPad(slot.id, null)}>{t("create.refs.marginsOff")}</button>
        </p>
      )}
    </li>
  );
}

/** The references of the request: numbered cards, in the order the model gets them. */
export default function Body() {
  const { t } = useTranslation();
  const slots = useReferences((s) => s.slots);
  const detail = useReferences((s) => s.detail);
  const picker = useRef<HTMLInputElement>(null);
  return (
    <div className="cr-refs">
      <div className="cr-ref-bar">
        <button type="button" className="cr-chip cr-small" onClick={() => picker.current?.click()}><ImagePlus size={16} />{t("create.refs.add")}</button>
        <input
          ref={picker}
          type="file"
          accept="image/png,image/jpeg,image/webp"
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
      {slots.length === 0 && <p className="cr-muted">{t("create.refs.empty")}</p>}
      <ol className="cr-ref-list">
        {slots.map((slot, at) => <Card key={slot.id} slot={slot} at={at} last={at === slots.length - 1} />)}
      </ol>
    </div>
  );
}
