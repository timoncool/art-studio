import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ListPlus, X } from "lucide-react";
import { named } from "../../lib/a11y";
import { useEscapeLayer } from "../../lib/escape";
import { readLinks } from "./modelsLogic";
import { usePicks } from "./picksStore";

const LINES = 8;

export default function LinksSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  useEscapeLayer(onClose);
  const [text, setText] = useState("");
  const [review, setReview] = useState<ReturnType<typeof readLinks> | null>(null);
  const dialog = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const panel = dialog.current;
    field.current?.focus();
    return () => {
      const active = document.activeElement;
      if (opener instanceof HTMLElement && opener.isConnected &&
        (active === document.body || panel?.contains(active))) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  const submit = () => {
    if (!review) {
      if (text.trim()) setReview(readLinks(text));
      return;
    }
    if (review.found.length === 0) return;
    usePicks.getState().add(review.found);
    if (review.bad.length === 0) return onClose();
    setText(review.bad.join("\n"));
    setReview({ found: [], bad: review.bad });
  };

  return (
    <div className="md-key-scrim" onClick={onClose}>
      <form ref={dialog} className="md-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(event) => event.stopPropagation()} onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <div className="md-key-head">
          <span id={titleId} className="md-kick">{t("models.links.title")}</span>
          <button type="button" className="md-icon" {...named(t("a11y.close"))} onClick={onClose}><X size={16} /></button>
        </div>
        <p className="md-quiet">{t("models.links.hint")}</p>
        <textarea ref={field} className="md-input md-area mono" rows={LINES} value={text} spellCheck={false} aria-label={t("models.links.title")}
          onChange={(event) => { setText(event.target.value); setReview(null); }} />
        {review && review.found.length > 0 && <ul className="md-note break-all" role="list">
          {review.found.map(({ source, id }) => <li key={`${source}:${id}`}>{source}: {id}</li>)}
        </ul>}
        {review && review.bad.length > 0 && <div className="md-note bad break-all" role="alert">
          <p>{t("models.links.bad", { count: review.bad.length })}</p>
          <ul role="list">
            {review.bad.map((line, index) => <li key={index}>{line}</li>)}
          </ul>
        </div>}
        <div className="md-acts end">
          <button type="button" className="md-btn" onClick={onClose}>{t("common.cancel")}</button>
          <button type="submit" className="md-btn main" disabled={review ? review.found.length === 0 : !text.trim()}>
            {review && <ListPlus size={14} />}{review ? t("models.links.add") : t("models.links.review")}
          </button>
        </div>
      </form>
    </div>
  );
}
