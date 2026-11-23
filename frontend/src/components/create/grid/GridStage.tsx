import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronLeft, ChevronRight, Clock, Image as ImageIcon, MoreHorizontal, Play, RotateCcw, Square, TriangleAlert, X } from "lucide-react";
import { art } from "../../../lib/art";
import { layoutPage, pageCount, progress, type GridCell, type GridView } from "../../../lib/grids";
import { axisTitle, gridName } from "./names";
import ConfirmDialog from "../../ConfirmDialog";
import Lightbox from "../../viewer/Lightbox";
import type { LightboxItem } from "../../viewer/lightboxLogic";
import { CREATE_STEPS } from "../../viewer/repeat";
import { useGrids } from "./gridsStore";
import "./grid.css";

const live = (cell: GridCell) => cell.status === "queued" || cell.status === "running";

function Cell({ cell, where, onOpen }: { cell: GridCell | null; where: string; onOpen: () => void }) {
  const { t } = useTranslation();
  if (!cell) return <td className="gs-cell"><span className="gs-tile empty" /></td>;
  const state = t(`grid.cell.${cell.status}`, { pct: Math.round(cell.pct ?? 0) });
  const done = cell.status === "done" && cell.work;
  const failed = cell.status === "failed";
  return (
    <td className="gs-cell" data-mcp-row={where}>
      <button type="button" className={`gs-tile${live(cell) ? " wait" : ""}${failed ? " bad" : ""}`} disabled={!done}
        aria-label={`${where}: ${done ? t("grid.cell.open") : state}`} title={failed && cell.error_text ? cell.error_text : undefined} onClick={onOpen}>
        {done ? <img src={art.thumbUrl(cell.work as string, 384)} alt="" loading="lazy" /> : (
          <span className="gs-state">
            {cell.status === "queued" && <Clock size={16} aria-hidden="true" />}
            {failed && <TriangleAlert size={16} aria-hidden="true" />}
            <span>{state}</span>
          </span>
        )}
        {cell.status === "running" && <span className="gs-bar" style={{ width: `${Math.max(2, Math.min(100, cell.pct ?? 0))}%` }} />}
      </button>
    </td>
  );
}

function Pages({ view, page }: { view: GridView; page: number }) {
  const { t } = useTranslation();
  const setPage = useGrids((s) => s.setPage);
  const pages = view.labels[2] ?? [];
  if (pages.length < 2) return null;
  const axis = view.axes[2] ? axisTitle(view.axes[2], t) : "";
  if (pages.length <= 5) {
    return (
      <div className="cr-seg" role="group" aria-label={axis}>
        {pages.map((label, at) => (
          <button key={at} type="button" className={at === page ? "on" : ""} aria-current={at === page ? "page" : undefined} onClick={() => setPage(at)}>{label}</button>
        ))}
      </div>
    );
  }
  return (
    <div className="gs-pager" role="group" aria-label={axis}>
      <button type="button" className="cr-icon" disabled={page === 0} aria-label={t("grid.view.pageBack")} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
      <span className="mono">{t("grid.view.pageOf", { axis, label: pages[page], at: page + 1, total: pages.length })}</span>
      <button type="button" className="cr-icon" disabled={page >= pages.length - 1} aria-label={t("grid.view.pageNext")} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button>
    </div>
  );
}

function StopMenu({ id }: { id: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const stop = useGrids((s) => s.stop);
  return (
    <span className="gs-menu-box">
      <button type="button" className="cr-act" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Square size={15} />{t("grid.view.stop")}<ChevronDown size={14} /></button>
      {open && (
        <span className="cr-menu gs-menu" role="menu">
          <button type="button" role="menuitem" onClick={() => { setOpen(false); void stop(id, "after_current"); }}>{t("grid.view.stopAfter")}</button>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); void stop(id, "now"); }}>{t("grid.view.stopNow")}</button>
        </span>
      )}
    </span>
  );
}

function Actions({ view, page }: { view: GridView; page: number }) {
  const { t } = useTranslation();
  const busy = useGrids((s) => s.busy);
  const resume = useGrids((s) => s.resume);
  const retry = useGrids((s) => s.retry);
  const remove = useGrids((s) => s.remove);
  const savePicture = useGrids((s) => s.savePicture);
  const [more, setMore] = useState(false);
  const [asking, setAsking] = useState(false);
  const [saved, setSaved] = useState(false);
  const interrupted = view.cells.filter((cell) => cell.status === "interrupted").length;
  const failed = view.cells.filter((cell) => cell.status === "failed").length;
  const made = view.cells.filter((cell) => cell.status === "done").length;
  return (
    <div className="cr-actions on gs-actions">
      {view.live && <StopMenu id={view.id} />}
      {interrupted > 0 && <button type="button" className="cr-act" disabled={busy} onClick={() => void resume(view.id)}><Play size={15} />{t("grid.view.continue", { count: interrupted })}</button>}
      {failed > 0 && <button type="button" className="cr-act" disabled={busy} onClick={() => void retry(view.id)}><RotateCcw size={15} />{t("grid.view.retry", { count: failed })}</button>}
      <button type="button" className="cr-act" disabled={busy || made === 0} onClick={async () => setSaved((await savePicture(view.id, page)) !== null)}><ImageIcon size={15} />{t("grid.view.save")}</button>
      {saved && <span className="cr-muted" role="status">{t("grid.view.saved")}</span>}
      <span className="cr-sp" />
      <span className="gs-menu-box">
        <button type="button" className="cr-icon" aria-haspopup="menu" aria-expanded={more} title={t("grid.view.more")} aria-label={t("grid.view.more")} onClick={() => setMore(!more)}><MoreHorizontal size={16} /></button>
        {more && (
          <span className="cr-menu gs-menu end" role="menu">
            <a role="menuitem" href={art.gridPictureUrl(view.id, page, made)} download={`grid-${view.id}-${page + 1}.png`} onClick={() => setMore(false)}>{t("grid.view.download")}</a>
            <button type="button" role="menuitem" aria-disabled={view.live} title={view.live ? t("grid.view.removeBusy") : undefined}
              onClick={() => { if (view.live) return; setMore(false); setAsking(true); }}>{t("grid.view.remove")}</button>
          </span>
        )}
      </span>
      {asking && (
        <ConfirmDialog title={t("grid.view.removeTitle")} message={t("grid.view.removeText", { count: made })} confirmLabel={t("grid.view.remove")} danger
          onConfirm={async () => { setAsking(false); await remove(view.id); }} onCancel={() => setAsking(false)} />
      )}
    </div>
  );
}

/** The open grid in the middle of the screen: a table of its cells under the values of its axes. */
export default function GridStage({ id }: { id: string }) {
  const { t } = useTranslation();
  const view = useGrids((s) => s.views[id]);
  const page = useGrids((s) => s.page);
  const failure = useGrids((s) => s.failure);
  const close = useGrids((s) => s.close);
  const refresh = useGrids((s) => s.refresh);
  const [viewing, setViewing] = useState<string | null>(null);
  const table = useRef<HTMLTableElement>(null);
  const isLive = view?.live ?? true;
  useEffect(() => {
    if (!isLive) return;
    const timer = window.setInterval(() => void refresh(id), 1500);
    return () => window.clearInterval(timer);
  }, [id, isLive, refresh]);
  if (!view) {
    return <div className="gs-stage"><p className="cr-muted" aria-busy={!failure}>{failure ?? t("grid.view.loading")}</p></div>;
  }
  const shown = Math.min(page, pageCount(view) - 1);
  const laid = layoutPage(view, shown);
  const { done, failed, total } = progress(view);
  const name = gridName(view, t);
  const axes = view.axes.slice(0, 2).map((axis) => axisTitle(axis, t));
  const items: LightboxItem[] = laid.cells.flat().flatMap((cell) => (cell?.status === "done" && cell.work ? [{
    id: cell.work, prompt: cell.prompt ?? view.base.prompt ?? "", model: cell.model ?? view.base.model,
    width: cell.width ?? view.base.width ?? 1024, height: cell.height ?? view.base.height ?? 1024, steps: cell.steps, seed: cell.seed, group: view.id,
  }] : []));
  const where = (row: number, column: number) => [laid.columns[column], laid.rows[row]].filter(Boolean).join(" × ");
  // arrows move between the cells: the table is one stop of Tab
  const onKey = (event: KeyboardEvent<HTMLTableElement>) => {
    const tiles = [...(table.current?.querySelectorAll<HTMLButtonElement>(".gs-tile") ?? [])];
    const at = tiles.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const columns = laid.columns.length;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns, Home: -(at % columns), End: columns - 1 - (at % columns) }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    tiles[Math.max(0, Math.min(tiles.length - 1, at + step))]?.focus();
  };
  return (
    <div className="gs-stage">
      <div className="gs-head">
        <b className="gs-name">{name}</b>
        <span className="cr-muted mono">{t("grid.view.progress", { done, total })}{failed > 0 ? ` · ${t("grid.view.failed", { count: failed })}` : ""}</span>
        <span className="cr-grow" />
        <Pages view={view} page={shown} />
        <button type="button" className="cr-icon" title={t("grid.view.close")} aria-label={t("grid.view.close")} onClick={close}><X size={16} /></button>
      </div>
      {failure && <div className="cr-note warn" role="alert">{failure}</div>}
      <div className="gs-scroll">
        <table ref={table} className="gs-table" onKeyDown={onKey}>
          <caption className="gs-caption">{t("grid.view.caption", { name })}</caption>
          <thead>
            <tr>
              <th scope="col" className="gs-corner"><span>{axes[0]}</span>{axes[1] && <span className="cr-muted">{axes[1]}</span>}</th>
              {laid.columns.map((label, at) => <th key={at} scope="col" className="gs-col" title={label}>{label}</th>)}
            </tr>
          </thead>
          <tbody>
            {laid.rows.map((label, row) => (
              <tr key={row}>
                <th scope="row" className="gs-row" title={label}>{label}</th>
                {laid.cells[row].map((cell, column) => (
                  <Cell key={column} cell={cell} where={where(row, column)} onOpen={() => cell?.work && setViewing(cell.work)} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Actions view={view} page={shown} />
      {viewing && (
        <Lightbox items={items} currentId={viewing} steps={CREATE_STEPS} startCompare={false} onChange={setViewing} onClose={() => setViewing(null)} />
      )}
    </div>
  );
}
