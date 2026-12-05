import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderOpen, FolderPlus, LayoutGrid, Pin, Search, TriangleAlert, X } from "lucide-react";
import { useEscapeLayer } from "../../lib/escape";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { ringOf, runningOf, stepOver, switcherRows, type SwitcherRow } from "./projectsLogic";
import { useProjects } from "./projectStore";

/** How far a project's pictures are: an arc with the percent this window knows, a turning arc when they were started elsewhere. */
export function Ring({ pct, label }: { pct: number | null; label: string }) {
  const round = 2 * Math.PI * 6;
  return (
    <svg className={`pj-ring${pct === null ? " turning" : ""}`} viewBox="0 0 16 16" width="16" height="16" role="img" aria-label={label}>
      <circle cx="8" cy="8" r="6" className="pj-ring-track" />
      <circle cx="8" cy="8" r="6" className="pj-ring-arc" strokeDasharray={round} strokeDashoffset={round * (1 - (pct === null ? 0.3 : Math.max(4, pct) / 100))} />
    </svg>
  );
}

type Item =
  | { kind: "project"; row: SwitcherRow }
  | { kind: "new" | "none" | "all" };

/** Ctrl+P: the projects whose pictures are being made, then the recent ones; typed text narrows the list, the arrows and Enter pick. */
export default function ProjectSwitcher() {
  const { t } = useTranslation();
  const projects = useProjects((s) => s.switcherProjects);
  const current = useProjects((s) => s.current);
  const listError = useProjects((s) => s.switcherError);
  const tasks = useCreate((s) => s.tasks);
  const setSection = useStore((s) => s.setSection);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const close = () => {
    useProjects.getState().set({ switcher: false });
    // the keys go back to where they were typed: the prompt field keeps the caret
    window.setTimeout(() => { if (opener?.isConnected) opener.focus(); }, 0);
  };
  useEscapeLayer(close);
  useEffect(() => {
    input.current?.focus();
    void useProjects.getState().refreshSwitcher();
  }, []);
  const items = useMemo((): Item[] => {
    const rows = switcherRows(projects, query).map((row): Item => ({ kind: "project", row }));
    return [...rows, { kind: "new" }, ...(current ? [{ kind: "none" } as Item] : []), { kind: "all" }];
  }, [projects, query, current]);
  // the open project cannot be closed while its pictures are being made
  const running = current ? runningOf(current.id, projects, tasks) : 0;
  const blocked = items.map((item) => (item.kind === "project" && !!item.row.project.broken) || (item.kind === "none" && running > 0));
  const pick = (item: Item | undefined) => {
    if (!item || (item.kind === "none" && running > 0)) return;
    const store = useProjects.getState();
    if (item.kind === "project") {
      if (item.row.project.broken) return;
      close();
      void store.open(item.row.project.id).then((opened) => { if (opened) setSection("create"); });
      return;
    }
    close();
    if (item.kind === "new") void store.createProject(query).then((made) => { if (made) setSection("create"); });
    else if (item.kind === "none") void store.leave();
    else {
      store.set({ page: true });
      setSection("home");
    }
  };
  const shownAt = blocked[at] ? stepOver(blocked, at, 1) : Math.min(at, items.length - 1);
  const keys = useRef({ items, at: shownAt, blocked, pick });
  useEffect(() => {
    keys.current = { items, at: shownAt, blocked, pick };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const now = keys.current;
      if (event.key === "ArrowDown") { event.preventDefault(); setAt(stepOver(now.blocked, now.at, 1)); }
      else if (event.key === "ArrowUp") { event.preventDefault(); setAt(stepOver(now.blocked, now.at, -1)); }
      else if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); now.pick(now.items[now.at]); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const firstRecent = items.findIndex((item) => item.kind === "project" && item.row.part === "recent");
  const label = (item: Item) => {
    if (item.kind === "new") return query.trim() ? t("projects.switcher.newNamed", { name: query.trim() }) : t("projects.switcher.new");
    if (item.kind === "none") return running > 0 ? t("projects.switcher.noneRunning", { count: running }) : t("projects.switcher.none");
    return t("projects.switcher.all");
  };
  const ICONS = { new: FolderPlus, none: X, all: LayoutGrid } as const;
  return (
    <div className="pj-switch-scrim" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div className="pj-switch glass-panel" role="dialog" aria-modal="true" aria-label={t("projects.switcher.title")}>
        <div className="pj-switch-head">
          <Search size={15} aria-hidden="true" />
          <input ref={input} value={query} placeholder={t("projects.switcher.placeholder")} aria-label={t("projects.switcher.title")} onChange={(event) => { setQuery(event.target.value); setAt(0); }} />
        </div>
        {listError && <div className="pj-fail" role="alert">{t("projects.listFailed", { detail: listError })}</div>}
        <ul role="listbox" aria-label={t("projects.switcher.title")}>
          {items.map((item, index) => {
            const on = index === shownAt;
            if (item.kind !== "project") {
              const Icon = ICONS[item.kind];
              return (
                <li key={item.kind} role="option" aria-selected={on} aria-disabled={blocked[index]} className={`pj-row act${on ? " on" : ""}${blocked[index] ? " broken" : ""}`}
                  onMouseEnter={() => { if (!blocked[index]) setAt(index); }} onClick={() => pick(item)}>
                  <Icon size={15} aria-hidden="true" /><span className="pj-row-name">{label(item)}</span>
                </li>
              );
            }
            const { project, part } = item.row;
            return (
              <li key={project.id} role="option" aria-selected={on} aria-disabled={!!project.broken} className={`pj-row${on ? " on" : ""}${project.broken ? " broken" : ""}`}
                onMouseEnter={() => { if (!project.broken) setAt(index); }} onClick={() => pick(item)}>
                {index === 0 && part === "open" && <span className="pj-row-part">{t("projects.switcher.open")}</span>}
                {index === firstRecent && <span className="pj-row-part">{t("projects.switcher.recent")}</span>}
                {project.broken ? <TriangleAlert size={15} aria-hidden="true" /> : project.running > 0
                  ? <Ring pct={ringOf(project.id, tasks)} label={t("projects.running", { count: project.running })} />
                  : project.pinned ? <Pin size={15} aria-hidden="true" /> : <FolderOpen size={15} aria-hidden="true" />}
                <span className="pj-row-name">{project.name}</span>
                {project.broken && <small>{project.broken.detail}</small>}
                {project.id === current?.id && <small>{t("projects.switcher.current")}</small>}
                {!project.broken && project.running > 0 && <small className="mono">{t("projects.running", { count: project.running })}</small>}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
