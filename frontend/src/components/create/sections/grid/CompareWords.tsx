import { useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Grid2x2Plus } from "lucide-react";
import { useEscapeLayer } from "../../../../lib/escape";
import { compare } from "./entry";
import { useGrid } from "./store";
import "./grid.css";

const WAYS = ["replace", "matrix", "drop"] as const;

/** «Compare words» in the prompt's tools: the pictures of the words stand as a table with labels, unlike the variants. */
export default function CompareWords({ boxRef }: { boxRef: RefObject<HTMLTextAreaElement | null> }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  useEscapeLayer(() => setOpen(false), open, false);
  const pick = (way: (typeof WAYS)[number]) => {
    setOpen(false);
    const box = boxRef.current;
    const chosen = box ? box.value.slice(box.selectionStart, box.selectionEnd).trim() : "";
    compare(way);
    const draft = useGrid.getState().drafts.at(-1);
    if (way === "replace" && chosen && draft?.what === "replace" && !draft.find) useGrid.getState().update(draft.id, { find: chosen });
  };
  return (
    <span className="gs-menu-box">
      <button type="button" className={`cr-icon${open ? " on" : ""}`} title={t("grid.compareWordsHint")} aria-label={t("grid.compareWords")} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Grid2x2Plus size={16} />
      </button>
      {open && (
        <span className="cr-menu gr-words-menu" role="menu">
          {WAYS.map((way) => <button key={way} type="button" role="menuitem" onClick={() => pick(way)}>{t(`grid.what.${way}`)}</button>)}
        </span>
      )}
    </span>
  );
}
