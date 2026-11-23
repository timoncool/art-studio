import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, LayoutGrid, TriangleAlert } from "lucide-react";
import { art } from "../../../lib/art";
import { progress, type GridSummary } from "../../../lib/grids";
import { useGrids, WATCHED } from "./gridsStore";
import { gridName } from "./names";

/** The grids of the project at the top of the task strip, under a heading that folds: each one cell, its cells are not listed as tasks. */
export default function GridEntries({ grids }: { grids: GridSummary[] }) {
  const { t } = useTranslation();
  const shown = useGrids((s) => s.shown);
  const views = useGrids((s) => s.views);
  const open = useGrids((s) => s.open);
  const [folded, setFolded] = useState(false);
  const running = grids.slice(0, WATCHED).filter((grid) => grid.id !== shown && views[grid.id]?.live).map((grid) => grid.id).join(",");
  // the open grid follows itself; the others that still make pictures are read now and then for their line here
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => { for (const id of running.split(",")) void useGrids.getState().refresh(id); }, 3000);
    return () => window.clearInterval(timer);
  }, [running]);
  if (grids.length === 0) return null;
  return (
    <section className="gs-entries" aria-label={t("grid.view.list", { count: grids.length })}>
      <button type="button" className="gs-entries-head" aria-expanded={!folded} onClick={() => setFolded(!folded)}>
        {folded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        <span className="cr-kick cr-st2">{t("grid.view.list", { count: grids.length })}</span>
      </button>
      {!folded && (
        <ul className="cr-task-list gs-entries-list">
          {grids.map((grid) => {
            const view = views[grid.id];
            const name = gridName(grid, t);
            const cover = view?.cells.find((cell) => cell.status === "done" && cell.work)?.work;
            const made = view ? progress(view) : null;
            const line = made
              ? `${t("grid.view.progress", { done: made.done, total: made.total })}${made.failed ? ` · ${t("grid.view.failed", { count: made.failed })}` : ""}`
              : t("grid.summary", { count: grid.cells });
            return (
              <li key={grid.id} className="cr-cell" data-mcp-row={name}>
                <button type="button" className="cr-tr cr-cell-main" aria-current={shown === grid.id} title={t("grid.view.open", { name })} onClick={() => void open(grid.id)}>
                  <span className={`cr-tk${shown === grid.id ? " on" : ""}${view?.live ? " wait" : ""}`}>
                    {cover && <img src={art.thumbUrl(cover, 192)} alt="" />}
                    <span className="gs-badge" aria-hidden="true"><LayoutGrid size={13} /></span>
                    <span className="cr-n mono">{grid.cells}</span>
                    {made && made.failed > 0 && <span className="cr-ov bad"><TriangleAlert size={12} /></span>}
                  </span>
                  <span className="cr-ti">
                    <b>{name}</b>
                    <small className={made && made.failed > 0 ? "bad" : undefined}>{line}</small>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
