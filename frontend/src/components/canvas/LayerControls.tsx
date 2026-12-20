import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Contrast, Folder, Pencil, Type } from "lucide-react";
import { named } from "../../lib/a11y";
import { documentApi } from "./canvasApi";
import type { CanvasLayer, HashRef } from "./canvasTypes";

function Thumbnail({ media, pid, doc }: { media: HashRef | Blob; pid: string; doc: string }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const img = ref.current;
    if (!img) return;
    const url = "hash" in media ? documentApi.mediaUrl(pid, doc, media.hash) : URL.createObjectURL(media);
    img.hidden = false;
    img.src = url;
    return () => { if (!("hash" in media)) URL.revokeObjectURL(url); };
  }, [media, pid, doc]);
  return <img ref={ref} loading="lazy" decoding="async" alt="" draggable={false} onError={e => { e.currentTarget.hidden = true; }} />;
}

export function LayerTitle({ layer, pid, doc, name, selected, locked, choose, rename, editText }: {
  layer: CanvasLayer; pid: string; doc: string; name: string; selected: boolean; locked: boolean;
  choose: () => void; rename: (name: string) => void; editText: (button: HTMLButtonElement) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (editing) { field.current?.focus(); field.current?.select(); }
    else if (returnFocus.current) { returnFocus.current = false; trigger.current?.focus(); }
  }, [editing]);
  const begin = () => { if (!locked) { choose(); setEditing(true); } };
  const preview = layer.kind === "text" ? <Type size={17} /> : layer.kind === "filter" ? <Contrast size={16} />
    : layer.node.kind === "stack" ? <Folder size={16} />
    : <Thumbnail media={layer.node.png} pid={pid} doc={doc} />;
  return <>
    <button ref={trigger} type="button" className="cv-layer-name" aria-pressed={selected} title={name}
      onClick={choose} onDoubleClick={event => layer.kind === "text" ? editText(event.currentTarget) : begin()}
      onKeyDown={event => {
        if (event.key === "F2" && !locked) { event.preventDefault(); event.stopPropagation(); begin(); }
      }}>
      <span className="cv-miniature" aria-hidden="true">{preview}</span>
      {!editing && <span className="cv-layer-caption">{name}</span>}
    </button>
    {editing ? <input ref={field} className="cv-layer-rename cr-input" defaultValue={name}
      aria-label={t("canvas.name")} draggable={false}
      onKeyDown={event => {
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.stopPropagation();
        event.preventDefault();
        if (event.key === "Escape") event.currentTarget.value = name;
        returnFocus.current = true;
        event.currentTarget.blur();
      }}
      onBlur={event => {
        const value = event.currentTarget.value.trim();
        setEditing(false);
        if (value && value !== name && !locked) rename(value);
      }} /> : selected && <button type="button" className="cv-icon cv-rename-trigger"
        disabled={locked} {...named(t("canvas.renameLayer"))} onClick={begin}><Pencil size={13} /></button>}
  </>;
}

// A drag changes the readout immediately, but makes just one undoable edit.
export function LayerOpacity({ value, disabled, commit }: {
  value: number; disabled: boolean; commit: (percent: number) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(String(value));
  const dragging = useRef(false);
  const apply = (n: number) => {
    const valid = Number.isInteger(n) && n >= 0 && n <= 100;
    setDraft(String(valid ? n : value));
    if (valid && n !== value && !disabled) commit(n);
  };
  const label = t("canvas.opacity");
  return <div className="cv-opacity" title={label}>
    <input type="range" min={0} max={100} step={1} aria-label={label} aria-valuetext={draft + "%"}
      disabled={disabled} value={draft || value}
      onPointerDown={event => {
        if (event.button !== 0) return;
        dragging.current = true;
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onChange={event => {
        if (dragging.current) setDraft(event.currentTarget.value);
        else apply(event.currentTarget.valueAsNumber);
      }}
      onPointerUp={event => {
        if (!dragging.current) return;
        dragging.current = false;
        apply(event.currentTarget.valueAsNumber);
      }}
      onLostPointerCapture={() => { if (dragging.current) { dragging.current = false; setDraft(String(value)); } }}
      onPointerCancel={() => { dragging.current = false; setDraft(String(value)); }}
      onBlur={event => {
        if (dragging.current) { dragging.current = false; apply(event.currentTarget.valueAsNumber); }
      }} />
    <label><input type="number" aria-label={label} min={0} max={100} step={1} value={draft}
      disabled={disabled} onChange={e => setDraft(e.currentTarget.value)}
      onBlur={e => apply(e.currentTarget.valueAsNumber)}
      onKeyDown={e => {
        if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); setDraft(String(value)); }
        if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
      }} />%</label>
  </div>;
}
