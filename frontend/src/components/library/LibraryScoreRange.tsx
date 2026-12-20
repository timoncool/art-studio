import { useId, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import { useLibrarySearch } from "./librarySearch";
import { activeScore, moveBound, scoreFields, scorePatch, SCORES, type Bounds, type ScoreField } from "./scoreRange";

type Handle = 0 | 1;

export default function LibraryScoreRange() {
  const { t } = useTranslation();
  const id = useId();
  const filters = useLibrarySearch((s) => s.state);
  const setFilters = useLibrarySearch((s) => s.setFilters);
  const active = activeScore(filters);
  const [selected, setSelected] = useState<ScoreField>("quality_score");
  const field = active ?? selected;
  const source = SCORES[field];
  const bounds: Bounds = [filters[source.lower] ?? 0, filters[source.upper] ?? 100];
  return <fieldset className="lb-score-range grid min-w-0 gap-2">
    <legend id={id} className="cr-kick">{t("scoreRange.title")}</legend>
    <div className="flex items-center gap-1">
      <select className="lb-filter-input" aria-labelledby={id} value={field} onChange={(event) => {
        const next = scoreFields.find((key) => key === event.currentTarget.value);
        if (!next) return;
        setSelected(next);
        if (active) setFilters(scorePatch(next, bounds));
      }}>
        {scoreFields.map((key) => <option key={key} value={key}>{key === "quality_score" ? t("scoreRange.qualityModel", { name: t(SCORES[key].label) }) : t(SCORES[key].label)}</option>)}
      </select>
      <button className="lb-act" type="button" disabled={!active}
        aria-label={t("scoreRange.reset")} title={t("scoreRange.reset")} onClick={() => {
          setSelected(field);
          setFilters(scorePatch(field));
        }}><RotateCcw size={15} aria-hidden="true" /></button>
    </div>
    <Range key={field} id={id} bounds={bounds} onCommit={(next) => setFilters(scorePatch(field, next))} />
    <p className="text-xs text-[var(--color-muted)]">{t(source.hint)}</p>
  </fieldset>;
}

function Range({ bounds, onCommit, id }: { bounds: Bounds; onCommit: (values: Bounds) => void; id: string }) {
  const { t } = useTranslation();
  const rail = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; index: Handle; start: Bounds } | null>(null);
  const [draft, setDraft] = useState<Bounds | null>(null);
  const values = draft ?? bounds;
  const at = (event: PointerEvent) => {
    const box = rail.current!.getBoundingClientRect();
    return Math.round(100 * (event.clientX - box.left) / Math.max(1, box.width));
  };
  // Update the handles continuously, but run a single library search on release.
  return <>
    <div className="lb-score-inputs">
      {([0, 1] as const).map((i) => <label key={i}>
        <span id={id + i}>{t(i === 0 ? "scoreRange.from" : "scoreRange.to")}</span>
        <input className="lb-filter-input" type="number" step="1" min={i === 0 ? 0 : values[0]} max={i === 0 ? values[1] : 100}
          key={values[i]} defaultValue={values[i]} onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
            if (event.key === "Escape") { event.stopPropagation(); event.currentTarget.value = String(values[i]); event.currentTarget.blur(); }
          }} onBlur={(event) => {
            const n = event.currentTarget.valueAsNumber;
            const next = Number.isFinite(n) ? moveBound(bounds, i, n) : bounds;
            event.currentTarget.value = String(next[i]);
            if (next[i] !== bounds[i]) onCommit(next);
          }} />
      </label>)}
    </div>
    <div className="lb-score-track" onPointerDown={(event) => {
      if (event.button !== 0 || drag.current) return;
      const value = at(event);
      const mid = (bounds[0] + bounds[1]) / 2;
      const index = value < mid || (value === mid && mid === 100) ? 0 : 1;
      const thumb = rail.current!.querySelectorAll("button")[index];
      thumb.focus({ preventScroll: true });
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointer: event.pointerId, index, start: bounds };
      setDraft(moveBound(bounds, index, value));
    }} onPointerMove={(event) => {
      const held = drag.current;
      if (held?.pointer === event.pointerId) setDraft(moveBound(held.start, held.index, at(event)));
    }} onPointerUp={(event) => {
      const held = drag.current;
      if (held?.pointer !== event.pointerId) return;
      drag.current = null;
      setDraft(null);
      const next = moveBound(held.start, held.index, at(event));
      if (next[held.index] !== held.start[held.index]) onCommit(next);
    }} onLostPointerCapture={(event) => {
      if (drag.current?.pointer === event.pointerId) { drag.current = null; setDraft(null); }
    }}>
      <div className="lb-score-rail" ref={rail}>
        <span style={{ left: values[0] + "%", right: (100 - values[1]) + "%" }} />
        {([0, 1] as const).map((i) => {
          const min = i === 0 ? 0 : values[0];
          const max = i === 0 ? values[1] : 100;
          return <button type="button" role="slider" key={i} aria-labelledby={id + i} className="lb-score-thumb"
            aria-valuemin={min} aria-valuemax={max} aria-valuenow={values[i]} style={{ left: values[i] + "%" }}
            onKeyDown={(event) => {
              const value = values[i];
              const keys: Record<string, number> = { Home: min, End: max, PageDown: value - 10, PageUp: value + 10,
                ArrowUp: value + 1, ArrowRight: value + 1, ArrowLeft: value - 1, ArrowDown: value - 1 };
              if (!Object.hasOwn(keys, event.key)) return;
              event.preventDefault();
              event.stopPropagation();
              onCommit(moveBound(values, i, keys[event.key]));
            }} />;
        })}
      </div>
    </div>
  </>;
}
