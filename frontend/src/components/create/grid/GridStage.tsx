import { transferLink } from "../imageTransfer";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronLeft, ChevronRight, Clock, Image as ImageIcon, MoreHorizontal, Play, RotateCcw, Square, TriangleAlert, X } from "lucide-react";
import { art } from "../../../lib/art";
import { layoutPage, pageCount, progress, type GridCell, type GridView } from "../../../lib/grids";
import { axisTitle, gridName } from "./names";
import ConfirmDialog from "../../ConfirmDialog";
import Lightbox from "../../viewer/Lightbox";
import type { LightboxItem } from "../../viewer/lightboxLogic";
import { CREATE_STEPS } from "../../viewer/repeat";
import { LaunchWorkActions } from "../LaunchParts";
import { axisLabel } from "../sections/grid/logic";
import { useMenu } from "../useMenu";
import { useGrids } from "./gridsStore";
import { moveIn } from "./tableKeys";
import "./grid.css";

const live = (cell: GridCell) => cell.status === "queued" || cell.status === "running";

function Cell({ cell, where, coordinate, descriptionId, ratio, current, onOpen, onFocus }: {
  cell: GridCell | null; where: string; coordinate: string; descriptionId: string;
  ratio: number; current: boolean; onOpen: () => void; onFocus: () => void;
}) {
  const { t } = useTranslation();
  const style = { aspectRatio: String(ratio) };
  if (!cell) {
    return (
      <td className="gs-cell">
        <span className="gs-tile empty" style={style} role="img" aria-label={coordinate} aria-describedby={descriptionId} tabIndex={current ? 0 : -1} onFocus={onFocus} />
        <span id={descriptionId} hidden>{t("grid.cell.gone")}</span>
      </td>
    );
  }
  const state = t(`grid.cell.${cell.status}`, { pct: Math.round(cell.pct ?? 0) });
  const done = cell.status === "done" && !!cell.work;
  const failed = cell.status === "failed";
  const reason = failed && cell.error_text ? cell.error_text : null;
  const description = done ? t("grid.cell.open") : reason ? `${state}. ${reason}` : state;
  return (
    <td className="gs-cell" data-mcp-row={where}>
      <button type="button" className={`gs-tile${live(cell) ? " wait" : ""}${failed ? " bad" : ""}`} style={style} aria-disabled={!done}
        tabIndex={current ? 0 : -1} aria-label={coordinate} aria-describedby={descriptionId}
        onFocus={onFocus} onClick={() => { if (done) onOpen(); }}>
        {done ? <img src={art.thumbUrl(cell.work as string, 384)} alt="" loading="lazy" /> : (
          <span className="gs-state">
            {cell.status === "queued" && <Clock size={16} aria-hidden="true" />}
            {failed && <TriangleAlert size={16} aria-hidden="true" />}
            <span>{state}</span>
            {reason && <small className="gs-reason">{reason}</small>}
          </span>
        )}
        {cell.status === "running" && <span className="gs-bar" style={{ width: `${Math.max(2, Math.min(100, cell.pct ?? 0))}%` }} />}
      </button>
      <span id={descriptionId} hidden>{description}</span>
    </td>
  );
}

function Pages({ view, page }: { view: GridView; page: number }) {
  const { t } = useTranslation();
  const setPage = useGrids((s) => s.setPage);
  const labels = view.labels[2];
  if (!labels || labels.length < 2) return null;
  const pages = labels.map((label, index) => axisLabel(view.axes[2], label, index));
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
  const { open, setOpen, box } = useMenu();
  const stop = useGrids((s) => s.stop);
  return (
    <div className="gs-menu-box" ref={box}>
      <button type="button" className="cr-act" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Square size={15} />{t("grid.view.stop")}<ChevronDown size={14} /></button>
      {open && (
        <div className="cr-menu gs-menu" role="menu">
          <button type="button" role="menuitem" onClick={() => { setOpen(false); void stop(id, "after_current"); }}>{t("grid.view.stopAfter")}</button>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); void stop(id, "now"); }}>{t("grid.view.stopNow")}</button>
        </div>
      )}
    </div>
  );
}

function Actions({ view, page }: { view: GridView; page: number }) {
  const { t } = useTranslation();
  const busy = useGrids((s) => s.busy);
  const stopping = useGrids((s) => s.stopping[view.id] === true);
  const resume = useGrids((s) => s.resume);
  const retry = useGrids((s) => s.retry);
  const remove = useGrids((s) => s.remove);
  const savePicture = useGrids((s) => s.savePicture);
  const { open: moreOpen, setOpen: setMoreOpen, box: moreBox } = useMenu();
  const [asking, setAsking] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 5000);
    return () => window.clearTimeout(timer);
  }, [saved]);
  const interrupted = view.cells.filter((cell) => cell.status === "interrupted").length;
  const failed = view.cells.filter((cell) => cell.status === "failed").length;
  const made = view.cells.filter((cell) => cell.status === "done").length;
  return (
    <div className="cr-actions on gs-actions">
      {view.live && !stopping && <StopMenu id={view.id} />}
      {view.live && stopping && <span className="cr-muted" role="status">{t("grid.view.stopping")}</span>}
      {interrupted > 0 && <button type="button" className="cr-act" disabled={busy} onClick={() => void resume(view.id)}><Play size={15} />{t("grid.view.continue", { count: interrupted })}</button>}
      {failed > 0 && <button type="button" className="cr-act" disabled={busy} onClick={() => void retry(view.id)}><RotateCcw size={15} />{t("grid.view.retry", { count: failed })}</button>}
      <button type="button" className="cr-act" disabled={busy || made === 0} onClick={async () => setSaved((await savePicture(view.id, page)) !== null)}><ImageIcon size={15} />{t("grid.view.save")}</button>
      {saved && <span className="cr-muted" role="status">{t("grid.view.saved")}</span>}
      <span className="cr-sp" />
      <div className="gs-menu-box" ref={moreBox}>
        <button type="button" className="cr-icon" aria-haspopup="menu" aria-expanded={moreOpen} title={t("grid.view.more")} aria-label={t("grid.view.more")} onClick={() => setMoreOpen(!moreOpen)}><MoreHorizontal size={16} /></button>
        {moreOpen && (
          <div className="cr-menu gs-menu end" role="menu">
            {made > 0 ? (
              <a role="menuitem" href={art.gridPictureUrl(view.id, page, made)} download={`grid-${view.id}-${page + 1}.png`} onClick={event => { transferLink(event); setMoreOpen(false); }}>{t("grid.view.download")}</a>
            ) : (
              <span role="menuitem" aria-disabled="true">{t("grid.view.download")}</span>
            )}
            <button type="button" role="menuitem" aria-disabled={view.live} title={view.live ? t("grid.view.removeBusy") : undefined}
              onClick={() => { if (view.live) return; setMoreOpen(false); setAsking(true); }}>{t("grid.view.remove")}</button>
          </div>
        )}
      </div>
      {asking && (
        <ConfirmDialog title={t("grid.view.removeTitle")} message={t("grid.view.removeText", { count: made })} confirmLabel={t("grid.view.remove")} danger
          onConfirm={async () => { setAsking(false); await remove(view.id); }} onCancel={() => setAsking(false)} />
      )}
    </div>
  );
}

/** The open grid in the middle of the screen: a table of its cells under the values of its axes. */
export default function GridStage({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const descriptionPrefix = useId();
  const view = useGrids((s) => s.views[id]);
  const page = useGrids((s) => s.page);
  const setPage = useGrids((s) => s.setPage);
  const failure = useGrids((s) => s.failure);
  const close = useGrids((s) => s.close);
  const refresh = useGrids((s) => s.refresh);
  const [viewing, setViewing] = useState<string | null>(null);
  const [current, setCurrent] = useState(0);
  const table = useRef<HTMLTableElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const isLive = view?.live ?? true;
  // a cell reached by the arrows stops beside the sticky headings, whatever their width in this language
  useLayoutEffect(() => {
    const box = scroller.current;
    const head = table.current?.querySelector<HTMLElement>("thead");
    const side = table.current?.querySelector<HTMLElement>(".gs-row");
    if (box) box.style.scrollPadding = `${head?.offsetHeight ?? 0}px 0 0 ${side?.offsetWidth ?? 0}px`;
  });
  useEffect(() => {
    if (!isLive) return;
    const timer = window.setInterval(() => void refresh(id), 1500);
    return () => window.clearInterval(timer);
  }, [id, isLive, refresh]);
  if (!view) {
    return <div className="gs-stage"><p className="cr-muted" aria-busy={!failure}>{failure ?? t("grid.view.loading")}</p></div>;
  }
  const pages = pageCount(view);
  const shown = Math.min(page, pages - 1);
  const laid = layoutPage(view, shown);
  const columnLabels = laid.columns.map((label, index) => axisLabel(view.axes[0], label, index));
  const rowLabels = laid.rows.map((label, index) => axisLabel(view.axes[1], label, index));
  const columns = columnLabels.length;
  const total = columns * laid.rows.length;
  const focused = Math.min(current, Math.max(0, total - 1));
  const { done, failed, total: cells } = progress(view);
  const name = gridName(view, t);
  const axes = view.axes.slice(0, 2).map((axis) => axisTitle(axis, t));
  const width = view.base.width ?? 1024;
  const height = view.base.height ?? 1024;
  const ratioOf = (cell: GridCell | null) => {
    const w = cell?.width ?? width;
    const h = cell?.height ?? height;
    return w > 0 && h > 0 ? w / h : 1;
  };
  const items: LightboxItem[] = laid.cells.flat().flatMap((cell) => (cell?.status === "done" && cell.work ? [{
    id: cell.work, prompt: cell.prompt ?? view.base.prompt ?? "", model: cell.model ?? view.base.model,
    width: cell.width ?? width, height: cell.height ?? height, steps: cell.steps, seed: cell.seed, group: view.id,
  }] : []));
  const pageLabel = view.labels[2]?.[shown];
  const pageTitle = pageLabel === undefined ? undefined : axisLabel(view.axes[2], pageLabel, shown);
  const positionFormat = new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language, { useGrouping: false });
  const onKey = (event: KeyboardEvent<HTMLTableElement>) => {
    if (event.key === "PageUp" || event.key === "PageDown") {
      if (pages < 2) return;
      event.preventDefault();
      setPage(Math.max(0, Math.min(pages - 1, shown + (event.key === "PageDown" ? 1 : -1))));
      return;
    }
    const next = moveIn(event.key, focused, columns, laid.rows.length);
    if (next === null) return;
    event.preventDefault();
    setCurrent(next);
    table.current?.querySelectorAll<HTMLElement>(".gs-tile")[next]?.focus();
  };
  return (
    <div className="gs-stage">
      <div className="gs-head">
        <b className="gs-name">{name}</b>
        <span className="cr-muted mono">{t("grid.view.progress", { done, total: cells })}{failed > 0 ? ` · ${t("grid.view.failed", { count: failed })}` : ""}</span>
        <span className="cr-grow" />
        <Pages view={view} page={shown} />
        <button type="button" className="cr-icon" title={t("grid.view.close")} aria-label={t("grid.view.close")} onClick={close}><X size={16} /></button>
      </div>
      {failure && <div className="cr-note warn" role="alert">{failure}</div>}
      <div className="gs-scroll" ref={scroller}>
        <table ref={table} className="gs-table" onKeyDown={onKey}>
          <caption className="gs-caption">{t("grid.view.caption", { name })}</caption>
          <thead>
            <tr>
              <th scope="col" className="gs-corner">
                <span>{t("grid.place.columns")}: {axes[0]}</span>
                {axes[1] && <span className="cr-muted">{t("grid.place.rows")}: {axes[1]}</span>}
              </th>
              {columnLabels.map((label, at) => <th key={at} scope="col" className="gs-col" title={label}>{label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rowLabels.map((label, row) => (
              <tr key={row}>
                <th scope="row" className="gs-row" title={label}>{label}</th>
                {laid.cells[row].map((cell, column) => {
                  const at = row * columns + column;
                  const positions = [column + 1];
                  const labels = [columnLabels[column]];
                  if (view.axes[1]) {
                    positions.push(row + 1);
                    labels.push(label);
                  }
                  if (pageTitle !== undefined) {
                    positions.push(shown + 1);
                    labels.push(pageTitle);
                  }
                  const where = labels.join(" × ");
                  const coordinate = `[${positions.map(positionFormat.format).join(", ")}] ${where}`;
                  return (
                    <Cell key={column} cell={cell} where={where} coordinate={coordinate} descriptionId={`${descriptionPrefix}-${shown}-${row}-${column}`}
                      ratio={ratioOf(cell)} current={at === focused}
                      onFocus={() => setCurrent(at)} onOpen={() => cell?.work && setViewing(cell.work)} />
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Actions view={view} page={shown} />
      {viewing && (
        <Lightbox items={items} currentId={viewing} steps={CREATE_STEPS} startCompare={false} onChange={setViewing} onClose={() => setViewing(null)}
          actions={(item) => <LaunchWorkActions work={item.id} onPick={() => setViewing(null)} />} />
      )}
    </div>
  );
}
