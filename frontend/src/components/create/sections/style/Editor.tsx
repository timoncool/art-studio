import PromptVoice from "../../../voice/PromptVoice";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { art, type PromptStyle } from "../../../../lib/art";
import ConfirmDialog from "../../../ConfirmDialog";
import FaultNote from "../../prompt/FaultNote";
import { useUnsavedDraft } from "../../prompt/useAway";
import { faultOf, type Fault } from "../../prompt/faults";
import { useVariants } from "../../prompt/variantsStore";
import { PARAM_FIELDS, paramTexts, paramsOf, type ParamId, type ParamTexts } from "./logic";
import { useStyle } from "./store";

/** A style made or changed by hand: its name, its text with `{prompt}` where the prompt goes, its negative part. A style that ships with the program is not edited. */
export default function Editor({ style, onDone }: { style: PromptStyle | null; onDone: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(style?.name ?? "");
  const [prompt, setPrompt] = useState(style?.prompt ?? "");
  const [negative, setNegative] = useState(style?.negative ?? "");
  const [texts, setTexts] = useState<ParamTexts>(() => paramTexts(style?.params));
  const [bad, setBad] = useState<ParamId | null>(null);
  const [fault, setFault] = useState<Fault | null>(null);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const changed = name !== (style?.name ?? "") || prompt !== (style?.prompt ?? "") || negative !== (style?.negative ?? "")
    || JSON.stringify(texts) !== JSON.stringify(paramTexts(style?.params));
  useUnsavedDraft(".st-pop", changed || asked);
  const [failed, setFailed] = useState<"save" | "remove" | null>(null);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setFault(null);
    try {
      await work();
      useVariants.getState().retry();
      await useStyle.getState().load();
      onDone();
    } catch (problem) {
      setFault(faultOf(problem));
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    const { params, bad } = paramsOf(texts);
    setBad(bad);
    if (bad) return Promise.resolve();
    setFailed("save");
    return run(async () => {
      if (style) {
        await art.updateStyle(style.id, { name: name.trim(), prompt, negative: negative.trim() === "" ? null : negative, params });
      } else {
        const made = await art.createStyle({ name: name.trim(), prompt, negative: negative.trim() === "" ? undefined : negative, params });
        useStyle.getState().toggle(made.id);
      }
    });
  };
  const remove = () => {
    setFailed("remove");
    return run(async () => {
      if (!style) return;
      await art.deleteStyle(style.id);
      useStyle.getState().remove(style.id);
    });
  };
  return (
    <form className="st-editor" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <b>{style ? t("prompts.style.editTitle") : t("prompts.style.newTitle")}</b>
      <label>{t("prompts.style.name")}<input className="cr-input" value={name} onChange={(event) => setName(event.target.value)} autoFocus /></label>
      <div className="flex items-end gap-2">
        <label className="min-w-0 flex-1">{t("prompts.style.text")}<textarea className="cr-input st-text mono" value={prompt} placeholder={t("prompts.style.textPlaceholder")} onChange={(event) => setPrompt(event.target.value)} /></label>
        <PromptVoice fieldKey={"style:text:" + (style?.id ?? "new")} label={t("prompts.style.text")}
          value={prompt} onChange={setPrompt} disabled={busy || asked} />
      </div>
      <div className="flex items-end gap-2">
        <label className="min-w-0 flex-1">{t("prompts.style.negative")}<textarea className="cr-input st-text mono" value={negative} onChange={(event) => setNegative(event.target.value)} /></label>
        <PromptVoice fieldKey={"style:negative:" + (style?.id ?? "new")} label={t("prompts.style.negative")}
          value={negative} onChange={setNegative} disabled={busy || asked} />
      </div>
      <small className="st-muted">{t("prompts.style.slotHint")}</small>
      <fieldset className="st-params">
        <legend>{t("prompts.style.paramsTitle")}</legend>
        {PARAM_FIELDS.map(({ id, number }) => (
          <label key={id}>{t(`prompts.style.param_${id}`)}
            <input className="cr-input mono" value={texts[id]} inputMode={number ? "decimal" : "text"} aria-invalid={bad === id}
              onChange={(event) => { setTexts({ ...texts, [id]: event.target.value }); setBad(null); }} />
          </label>
        ))}
      </fieldset>
      {bad && <div className="pf-fail" role="alert"><span>{t("prompts.style.paramBad", { name: t(`prompts.style.param_${bad}`) })}</span></div>}
      {fault && <FaultNote fault={fault} action={{ label: t("create.prompt.retry"), run: () => void (failed === "remove" ? remove() : save()) }} />}
      <div className="st-acts">
        <button type="submit" className="cr-main" disabled={busy || name.trim() === ""}>{t("prompts.style.save")}</button>
        <button type="button" className="cr-chip" onClick={onDone}>{t("prompts.cancel")}</button>
        {style && (
          <button type="button" className="cr-chip st-danger" disabled={busy} onClick={() => setAsked(true)}>{t("prompts.style.delete")}</button>
        )}
      </div>
      {style && asked && createPortal(
        <ConfirmDialog danger title={t("prompts.style.deleteTitle", { name: style.name })} message={t("prompts.style.deleteLoses")} confirmLabel={t("prompts.style.deleteConfirm")}
          onConfirm={() => { setAsked(false); return remove(); }} onCancel={() => setAsked(false)} />,
        document.body,
      )}
    </form>
  );
}
