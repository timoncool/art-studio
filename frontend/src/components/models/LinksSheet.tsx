import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ListPlus, X } from "lucide-react";
import { named } from "../../lib/a11y";
import { useEscapeLayer } from "../../lib/escape";
import { readLinks } from "./modelsLogic";
import { usePicks } from "./picksStore";

const LINES = 8;

/** Links to model pages, one per line: each model goes to the selection, where its file and size are read. A line that is no model's page stays in the field to be fixed. */
export default function LinksSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  useEscapeLayer(onClose);
  const [text, setText] = useState("");
  const [bad, setBad] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  useEffect(() => { field.current?.focus(); }, []);

  const add = () => {
    const read = readLinks(text);
    usePicks.getState().add(read.found);
    if (read.bad.length === 0) return onClose();
    setText(read.bad.join("\n"));
    setBad(read.bad.length);
  };

  return (
    <div className="md-key-scrim" onClick={onClose}>
      <form className="md-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(event) => event.stopPropagation()} onSubmit={(event) => { event.preventDefault(); add(); }}>
        <div className="md-key-head">
          <span id={titleId} className="md-kick">{t("models.links.title")}</span>
          <button type="button" className="md-icon" {...named(t("a11y.close"))} onClick={onClose}><X size={16} /></button>
        </div>
        <p className="md-quiet">{t("models.links.hint")}</p>
        <textarea ref={field} className="md-input md-area mono" rows={LINES} value={text} spellCheck={false} aria-label={t("models.links.title")}
          onChange={(event) => { setText(event.target.value); setBad(0); }} />
        {bad > 0 && <p className="md-note bad" role="alert">{t("models.links.bad", { count: bad })}</p>}
        <div className="md-acts end">
          <button type="button" className="md-btn" onClick={onClose}>{t("common.cancel")}</button>
          <button type="submit" className="md-btn main" disabled={!text.trim()}><ListPlus size={14} />{t("models.links.add")}</button>
        </div>
      </form>
    </div>
  );
}
