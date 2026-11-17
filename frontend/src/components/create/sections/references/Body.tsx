import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Crop, ImagePlus, AtSign, Ratio, X } from "lucide-react";
import type { ModelCard } from "../../../../lib/art";
import { useCreate } from "../../createStore";
import { addFiles, cropToForm, fitToForm, insertTag, takeSizeFrom } from "./actions";
import { dragged, limitOf, problemList, whole, type Detail, type Meaning, type Slot } from "./logic";
import { applyFix, dismissNotice, dismissOffer, move, remove, retry, setCrop, setDetail, setMeaning, setPad, toggle, urlOf, useReferences } from "./store";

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
        style={{ aspectRatio: `${slot.width || 1} / ${slot.height || 1}` }}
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
  const sent = slot.sent;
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
            <button type="button" className="cr-icon cr-small-icon" title={t("create.refs.insert", { n })} aria-label={t("create.refs.insert", { n })} onClick={() => insertTag(n)}><AtSign size={16} /></button>
            <span className="cr-grow" />
            <button type="button" className="cr-icon cr-small-icon" title={t("create.refs.earlier")} aria-label={t("create.refs.earlier")} disabled={at === 0} onClick={() => move(slot.id, -1)}><ChevronUp size={16} /></button>
            <button type="button" className="cr-icon cr-small-icon" title={t("create.refs.later")} aria-label={t("create.refs.later")} disabled={last} onClick={() => move(slot.id, 1)}><ChevronDown size={16} /></button>
            <button type="button" className="cr-icon cr-small-icon" title={t("create.refs.remove", { n })} aria-label={t("create.refs.remove", { n })} onClick={() => remove(slot.id)}><X size={16} /></button>
          </div>
        </div>
      </div>
      {cropping && <CropEditor slot={slot} />}
      {sent.state === "pending" && <p className="cr-muted cr-ref-line">{t("create.refs.preparing")}</p>}
      {sent.state === "failed" && (
        <p className="cr-ref-line bad">
          {t("create.refs.problem.failed", { n, detail: sent.detail })}{" "}
          <button type="button" className="cr-link" onClick={() => retry(slot.id)}>{t("create.refs.fix.retry")}</button>
        </p>
      )}
      {slot.offer && sent.state !== "failed" && (
        <div className="cr-ref-offer">
          <span>{t("create.refs.offer.text")}</span>
          <button type="button" className="cr-chip cr-small" onClick={() => cropToForm(slot)}>{t("create.refs.offer.crop")}</button>
          <button type="button" className="cr-chip cr-small" onClick={() => fitToForm(slot)}>{t("create.refs.offer.fit")}</button>
          <button type="button" className="cr-chip cr-small" onClick={() => dismissOffer(slot.id)}>{t("create.refs.offer.keep")}</button>
        </div>
      )}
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
export default function Body({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const slots = useReferences((s) => s.slots);
  const detail = useReferences((s) => s.detail);
  const notice = useReferences((s) => s.notice);
  const prompt = useCreate((s) => s.prompt);
  const picker = useRef<HTMLInputElement>(null);
  const notes = problemList(slots, model ? limitOf(model.caps) : undefined, prompt);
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
      {notice && (
        <p className="cr-ref-line cr-ref-notice">
          <span>{t(notice.key, notice.values ?? {})}</span>
          <button type="button" className="cr-icon cr-small-icon" title={t("create.refs.dismiss")} aria-label={t("create.refs.dismiss")} onClick={dismissNotice}><X size={14} /></button>
        </p>
      )}
      {slots.length === 0 && <p className="cr-muted">{t("create.refs.empty")}</p>}
      <ol className="cr-ref-list">
        {slots.map((slot, at) => <Card key={slot.id} slot={slot} at={at} last={at === slots.length - 1} />)}
      </ol>
      {notes.filter((note) => !/^references\.(failed|pending)/.test(note.id)).map((note) => (
        <p key={note.id} className="cr-ref-line bad">
          {t(note.key, note.values ?? {})}
          {note.fix && (
            <>
              {" "}
              <button type="button" className="cr-link" onClick={() => note.fix && applyFix(note.fix)}>{t(note.fix.key, note.fix.values ?? {})}</button>
            </>
          )}
        </p>
      ))}
    </div>
  );
}
