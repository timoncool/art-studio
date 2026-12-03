import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bookmark, Trash2, Undo2, X } from "lucide-react";
import Hint from "../../Hint";
import { useCreate } from "../createStore";
import { applyPreset, savePreset } from "./actions";
import { DEFAULTS_READ_FAILED, useKept } from "./kept";

/** What was just done, with the button that takes it back; gone after a few seconds. */
export function UndoNote() {
  const { t } = useTranslation();
  const undo = useKept((s) => s.undo);
  const takeBack = useKept((s) => s.takeBack);
  if (!undo) return null;
  return (
    <div className="cr-undo" role="status">
      <span>{t(undo.words.key, undo.words.values ?? {})}</span>
      <button type="button" className="cr-chip cr-small" onClick={takeBack}><Undo2 size={14} />{t("create.form.undo")}</button>
    </div>
  );
}


/** Why something asked of the form was not done and what to do about it; stays until hidden or the next try. */
export function FormNotice() {
  const { t } = useTranslation();
  const notice = useKept((s) => s.notice);
  const say = useKept((s) => s.say);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notice?.key === DEFAULTS_READ_FAILED) useCreate.setState({ panelOpen: true });
  }, [notice]);
  // the panel scrolls and the control that was refused may be at its far end
  useEffect(() => { if (notice) box.current?.scrollIntoView({ block: "nearest" }); }, [notice]);
  if (!notice) return null;
  return (
    <div ref={box} className="cr-undo cr-notice" role="alert">
      <span>{t(notice.key, notice.values ?? {})}</span>
      <button type="button" className="cr-icon cr-icon-s" title={t("create.form.noticeClose")} aria-label={t("create.form.noticeClose")} onClick={() => say(null)}><X size={15} /></button>
    </div>
  );
}

/** The button of the panel's head that opens the named presets. */
export function PresetsButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  return <button type="button" className="cr-icon" title={t("create.form.presets")} aria-label={t("create.form.presets")} aria-expanded={open} onClick={onToggle}><Bookmark size={16} /></button>;
}

/** The named presets of the form: apply one, delete one, keep the form as it stands under a name. */
export function Presets({ onApplied }: { onApplied: () => void }) {
  const { t } = useTranslation();
  const presets = useKept((s) => s.presets);
  const deletePreset = useKept((s) => s.deletePreset);
  const [name, setName] = useState("");
  const [withPrompt, setWithPrompt] = useState(false);
  const save = () => {
    if (savePreset(name, withPrompt) === null) setName("");
  };
  return (
    <div className="cr-presets">
      <div className="cr-label">{t("create.form.presets")} <Hint text={t("create.form.hint.presets")} /></div>
      {presets.length === 0 && <div className="cr-note">{t("create.form.presetsEmpty")}</div>}
      {presets.map((preset) => (
        <div key={preset.id} className="cr-preset">
          <button type="button" className="cr-chip cr-wide" title={t("create.form.presetApply", { name: preset.name })} onClick={() => { if (applyPreset(preset)) onApplied(); }}>
            <span>{preset.name}</span>
            {preset.withPrompt && <small className="cr-muted">{t("create.form.presetHasPrompt")}</small>}
          </button>
          <button type="button" className="cr-icon cr-icon-s" title={t("create.form.presetDelete", { name: preset.name })} aria-label={t("create.form.presetDelete", { name: preset.name })} onClick={() => deletePreset(preset.id)}><Trash2 size={15} /></button>
        </div>
      ))}
      <div className="cr-own">
        <input className="cr-input" value={name} maxLength={60} placeholder={t("create.form.presetName")} aria-label={t("create.form.presetName")} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") save(); }} />
        <button type="button" className="cr-chip cr-small" onClick={save}>{t("create.form.presetSave")}</button>
      </div>
      <label className="cr-check"><input type="checkbox" checked={withPrompt} onChange={(event) => setWithPrompt(event.target.checked)} />{t("create.form.presetWithPrompt")}</label>
    </div>
  );
}
