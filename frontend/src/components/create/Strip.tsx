import { useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, Clock, Link2, PanelLeftClose, PanelLeftOpen, RotateCcw, Rows2, Rows3, TriangleAlert } from "lucide-react";
import { art } from "../../lib/art";
import { pageZoom } from "../../lib/uiScale";
import { useCreate, type TaskView, type UnitView } from "./createStore";
import { dragWork } from "./feedDrag";
import { cellOf, feedKey, shownWork, worksOf } from "./feedLogic";
import { useFeed } from "./feedStore";
import { runKeyItem } from "./pictureActions";
import { useUnitLabel } from "./useUnitLabel";
import PanelHelp from "../shell/PanelHelp";
import type { GridSummary } from "../../lib/grids";
import { useGrids } from "./grid/gridsStore";
import GridEntries from "./grid/GridEntries";

type Peek = { work: string; top: number; left: number };

function Cell({ task, order, active, selected, picking, roving, onPeek, onOpen }: {
  task: TaskView; order: string[]; active: boolean; selected: boolean; picking: boolean; roving: boolean; onPeek: (peek: Peek | null) => void; onOpen: () => void;
}) {
  const { t } = useTranslation();
  const label = useUnitLabel();
  const models = useCreate((s) => s.models);
  const openContext = useFeed((s) => s.openContext);
  const cell = cellOf(task);
  const shown = shownWork(task);
  const live = cell.running && cell.running.frame > 0 && cell.running.jobId ? art.previewUrl(cell.running.jobId, cell.running.frame) : null;
  const unit = cell.running ?? task.units.find((one) => one.status === "queued") ?? null;
  const failure = task.units.find((one) => one.status === "error" || one.status === "cancelled");
  const title = task.prompt || t(`create.operation.${task.operation === "upscale" || task.operation === "extend" ? task.operation : "create"}`);
  const name = models.find((card) => card.id === task.model)?.name ?? task.model;
  const failureLine = (one: UnitView) => (one.status === "cancelled" ? t("create.cancelled") : t("create.feed.failed", { code: one.refusal.code ?? one.error ?? "?" }));
  const line = unit
    ? (unit.status === "queued" && cell.place ? t("create.queued", { position: cell.place }) : label(unit))
    : cell.phase === "failed" && failure ? failureLine(failure) : `${name} · ${t("create.pictures", { count: task.units.length })}`;
  const retry = cell.phase === "failed" ? task.recipe : undefined;
  const peek = (target: HTMLElement) => {
    if (!shown || cell.phase !== "done") return onPeek(null);
    const box = target.getBoundingClientRect();
    const zoom = pageZoom();
    onPeek({ work: shown, top: Math.max(8, Math.min(window.innerHeight / zoom - 280, (box.top + box.height / 2) / zoom - 136)), left: (box.right + 16) / zoom });
  };
  return (
    <li className={`cr-cell${selected ? " picked" : ""}${picking ? " picking" : ""}`} data-cell={task.id} data-mcp-row={title}>
      <button
        type="button"
        className="cr-tr cr-cell-main"
        title={title}
        aria-label={title}
        aria-current={active}
        tabIndex={roving ? 0 : -1}
        draggable={!!shown}
        onClick={onOpen}
        onContextMenu={(event) => { if (!shown) return; event.preventDefault(); onPeek(null); openContext(shown, event.clientX / pageZoom(), event.clientY / pageZoom()); }}
        onDragStart={(event) => { onPeek(null); if (shown) dragWork(event, shown); }}
        onPointerEnter={(event) => peek(event.currentTarget)}
        onPointerLeave={() => onPeek(null)}
        onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) peek(event.currentTarget); }}
        onBlur={() => onPeek(null)}
      >
        <span className={`cr-tk${active ? " on" : ""}${cell.phase === "waiting" || (cell.phase === "running" && !shown && !live) ? " wait" : ""}${cell.phase === "failed" ? " bad" : ""}`}>
          {live ? <img src={live} alt="" /> : shown && <img src={art.thumbUrl(shown, 192)} alt="" />}
          {cell.running && <i className="cr-tkbar" style={{ width: `${cell.running.pct}%` }} />}
          <span className="cr-n mono">{task.units.length}</span>
          {cell.running && cell.running.steps > 0 && <span className="cr-ov mono">{cell.running.step}/{cell.running.steps}</span>}
          {cell.phase === "waiting" && <span className="cr-ov mono"><Clock size={11} />{cell.place ?? ""}</span>}
          {cell.failed > 0 && failure && <span className="cr-ov bad" title={`${failureLine(failure)} ${t("create.feed.failedHint")}`}><TriangleAlert size={12} /></span>}
        </span>
        <span className="cr-ti">
          <b>{title}</b>
          <small className={cell.phase === "failed" ? "bad" : undefined}>{task.source && <Link2 size={11} aria-label={t("create.feed.madeFrom")} />}{line}</small>
          {cell.phase === "failed" && <small className="bad">{t("create.feed.failedHint")}</small>}
        </span>
      </button>
      {cell.phase === "failed" && (
        <button
          type="button"
          className="cr-chip cr-small cr-retry"
          disabled={!retry}
          title={retry ? t("create.feed.retry") : t("create.feed.retryUnknown")}
          tabIndex={roving ? 0 : -1}
          onClick={() => { if (retry) void useCreate.getState().enqueue(retry, task.units[0]?.size); }}
        ><RotateCcw size={14} /><span className="cr-rl">{t("create.feed.retry")}</span></button>
      )}
      <PickBox id={task.id} title={title} order={order} selected={selected} roving={roving} />
    </li>
  );
}

function PickBox({ id, title, order, selected, roving }: { id: string; title: string; order: string[]; selected: boolean; roving: boolean }) {
  const { t } = useTranslation();
  const toggleCell = useFeed((s) => s.toggleCell);
  const pickCell = useFeed((s) => s.pickCell);
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      className="cr-pick"
      title={t("create.feed.pick", { title })}
      aria-label={t("create.feed.pick", { title })}
      tabIndex={roving ? 0 : -1}
      onClick={(event: MouseEvent) => (event.shiftKey ? pickCell(order, id, { ctrl: event.ctrlKey || event.metaKey, shift: true }) : toggleCell(order, id))}
    >
      {selected && <Check size={12} strokeWidth={3} />}
    </button>
  );
}

/** The tasks of the session, newest first, as cells: a picture each, its place in the queue or its live step, and the flag for a batch action. */
export default function Strip({ tasks, active, grids = [] }: { tasks: TaskView[]; active: string | null; grids?: GridSummary[] }) {
  const { t } = useTranslation();
  const select = useCreate((s) => s.select);
  const recall = useCreate((s) => s.recall);
  const set = useCreate((s) => s.set);
  const tasksOpen = useCreate((s) => s.tasksOpen);
  const toggleTasks = useCreate((s) => s.toggleTasks);
  const selection = useFeed((s) => s.selection);
  const density = useFeed((s) => s.density);
  const toggleDensity = useFeed((s) => s.toggleDensity);
  const pickCell = useFeed((s) => s.pickCell);
  const toggleCell = useFeed((s) => s.toggleCell);
  const extendCells = useFeed((s) => s.extendCells);
  const selectEvery = useFeed((s) => s.selectEvery);
  const clearSelection = useFeed((s) => s.clearSelection);
  const removeWorks = useFeed((s) => s.removeWorks);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [peek, setPeek] = useState<Peek | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const order = tasks.map((task) => task.id);
  const roving = focusId && order.includes(focusId) ? focusId : active && order.includes(active) ? active : order[0] ?? null;
  const chosen = new Set(selection.cells);

  const open = (task: TaskView, viewer: boolean) => {
    useGrids.getState().close();
    select(task.id);
    void recall(task.id);
    const work = shownWork(task);
    if (viewer && work) set({ viewing: work });
  };
  const focusCell = (id: string) => {
    setFocusId(id);
    list.current?.querySelector<HTMLElement>(`[data-cell="${CSS.escape(id)}"] .cr-cell-main`)?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const target = event.target as HTMLElement;
    const id = target.closest<HTMLElement>("[data-cell]")?.dataset.cell ?? null;
    if (!id || ((target.getAttribute("role") === "checkbox" || target.classList.contains("cr-retry")) && (event.key === "Enter" || event.key === " "))) return;
    const act = feedKey(order, id, event, selection.cells.length > 0);
    if (!act) return;
    event.preventDefault();
    switch (act.do) {
      case "focus":
        focusCell(act.id);
        if (act.extend) extendCells(order, id, act.id);
        break;
      case "toggle": toggleCell(order, act.id); break;
      case "open": { const task = tasks.find((one) => one.id === act.id); if (task) open(task, true); break; }
      case "remove": {
        const cells = selection.cells.length ? selection.cells : [id];
        removeWorks(worksOf(tasks, cells));
        clearSelection();
        const next = order.find((one, at) => at > order.indexOf(id) && !cells.includes(one)) ?? [...order].reverse().find((one) => !cells.includes(one));
        if (next) window.requestAnimationFrame(() => focusCell(next));
        break;
      }
      case "item": {
        const work = shownWork(tasks.find((one) => one.id === act.id) ?? tasks[0]);
        if (work) runKeyItem(act.item, work);
        break;
      }
      case "all": selectEvery(order); break;
      case "clear": clearSelection(); break;
    }
  };
  return (
    <aside className={`cr-strip${density === "compact" ? " dense" : ""}`} aria-label={t("create.tasks")} inert={tasks.length === 0 && grids.length === 0}>
      <div className="cr-sh">
        <span className="cr-kick cr-st2">{t("create.tasks")}</span>
        <span className="cr-grow" />
        {tasksOpen && <PanelHelp topic="panels" />}
        <button type="button" className="cr-icon cr-st2" title={t("create.feed.density")} aria-label={t("create.feed.density")} aria-pressed={density === "compact"} onClick={toggleDensity}>
          {density === "compact" ? <Rows2 size={16} /> : <Rows3 size={16} />}
        </button>
        <button type="button" className="cr-icon" title={t("create.tasksToggle")} aria-label={t("create.tasksToggle")} aria-expanded={tasksOpen} onClick={toggleTasks}>
          {tasksOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
        </button>
      </div>
      <GridEntries grids={grids} />
      <ul className="cr-task-list" ref={list} aria-label={t("create.tasks")} onKeyDown={onKeyDown} onKeyUp={(event) => { if (event.key === " " && (event.target as HTMLElement).classList.contains("cr-cell-main")) event.preventDefault(); }} onClickCapture={(event) => {
        const main = (event.target as HTMLElement).closest<HTMLElement>(".cr-cell-main");
        const id = main?.closest<HTMLElement>("[data-cell]")?.dataset.cell;
        if (!id) return;
        setFocusId(id);
        if (event.shiftKey || event.ctrlKey || event.metaKey) {
          event.preventDefault();
          event.stopPropagation();
          pickCell(order, id, { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey }, roving);
        }
      }}>
        {tasks.map((task) => (
          <Cell key={task.id} task={task} order={order} active={task.id === active} selected={chosen.has(task.id)} picking={chosen.size > 0} roving={task.id === roving} onPeek={setPeek} onOpen={() => open(task, false)} />
        ))}
      </ul>
      {peek && <div className="cr-peek" style={{ top: peek.top, left: peek.left }} aria-hidden="true"><img src={art.thumbUrl(peek.work, 384)} alt="" /></div>}
    </aside>
  );
}
