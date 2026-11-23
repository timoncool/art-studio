import { useTranslation } from "react-i18next";
import { LayoutGrid } from "lucide-react";
import { art } from "../../../lib/art";
import { progress, type GridSummary } from "../../../lib/grids";
import { useGrids } from "./gridsStore";
import { gridName } from "./names";

/** The grids of the project at the top of the task strip: each one cell, its cells are not listed as tasks. */
export default function GridEntries({ grids }: { grids: GridSummary[] }) {
  const { t } = useTranslation();
  const shown = useGrids((s) => s.shown);
  const views = useGrids((s) => s.views);
  const open = useGrids((s) => s.open);
  if (grids.length === 0) return null;
  return (
    <ul className="cr-task-list gs-entries" aria-label={t("grid.view.badge")}>
      {grids.map((grid) => {
        const view = views[grid.id];
        const name = gridName(grid, t);
        const cover = view?.cells.find((cell) => cell.status === "done" && cell.work)?.work;
        const made = view ? progress(view) : null;
        const line = made ? t("grid.view.progress", { done: made.done, total: made.total }) : t("grid.summary", { count: grid.cells });
        return (
          <li key={grid.id} className="cr-cell" data-mcp-row={name}>
            <button type="button" className="cr-tr cr-cell-main" aria-current={shown === grid.id} title={t("grid.view.open", { name })} onClick={() => void open(grid.id)}>
              <span className={`cr-tk${shown === grid.id ? " on" : ""}`}>
                {cover && <img src={art.thumbUrl(cover, 192)} alt="" />}
                <span className="gs-badge" aria-hidden="true"><LayoutGrid size={13} /></span>
                <span className="cr-n mono">{grid.cells}</span>
              </span>
              <span className="cr-ti">
                <b>{name}</b>
                <small>{line}</small>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
