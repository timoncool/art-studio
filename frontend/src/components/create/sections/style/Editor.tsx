import { useState } from "react";
import { useTranslation } from "react-i18next";
import { art, type PromptStyle } from "../../../../lib/art";
import FaultNote from "../../prompt/FaultNote";
import { faultOf, type Fault } from "../../prompt/faults";
import { useStyle } from "./store";

/** A style made or changed by hand: its name, its text with `{prompt}` where the prompt goes, its negative part. A style that ships with the program is not edited. */
export default function Editor({ style, onDone }: { style: PromptStyle | null; onDone: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(style?.name ?? "");
  const [prompt, setPrompt] = useState(style?.prompt ?? "");
  const [negative, setNegative] = useState(style?.negative ?? "");
  const [fault, setFault] = useState<Fault | null>(null);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setFault(null);
    try {
      await work();
      await useStyle.getState().load();
      onDone();
    } catch (problem) {
      setFault(faultOf(problem));
    } finally {
      setBusy(false);
    }
  };
  const save = () => run(async () => {
    if (style) {
      await art.updateStyle(style.id, { name: name.trim(), prompt, negative: negative.trim() === "" ? null : negative });
    } else {
      const made = await art.createStyle({ name: name.trim(), prompt, negative: negative.trim() === "" ? undefined : negative });
      useStyle.getState().toggle(made.id);
    }
  });
  const remove = () => run(async () => {
    if (!style) return;
    await art.deleteStyle(style.id);
    useStyle.getState().remove(style.id);
  });
  return (
    <form className="st-editor" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <b>{style ? t("prompts.style.editTitle") : t("prompts.style.newTitle")}</b>
      <label>{t("prompts.style.name")}<input className="cr-input" value={name} onChange={(event) => setName(event.target.value)} autoFocus /></label>
      <label>{t("prompts.style.text")}<textarea className="cr-input st-text mono" value={prompt} placeholder={t("prompts.style.textPlaceholder")} onChange={(event) => setPrompt(event.target.value)} /></label>
      <label>{t("prompts.style.negative")}<textarea className="cr-input st-text mono" value={negative} onChange={(event) => setNegative(event.target.value)} /></label>
      <small className="st-muted">{t("prompts.style.slotHint")}</small>
      {fault && <FaultNote fault={fault} />}
      <div className="st-acts">
        <button type="submit" className="cr-main" disabled={busy || name.trim() === ""}>{t("prompts.style.save")}</button>
        <button type="button" className="cr-chip" onClick={onDone}>{t("prompts.cancel")}</button>
        {style && (
          <button type="button" className="cr-chip st-danger" disabled={busy} onClick={() => (asked ? void remove() : setAsked(true))}>
            {asked ? t("prompts.style.deleteSure") : t("prompts.style.delete")}
          </button>
        )}
      </div>
    </form>
  );
}
