import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Copy, Download, FolderInput, FolderPlus, LayoutGrid, List, Pencil, Pin, PinOff, Search, Trash2, TriangleAlert } from "lucide-react";
import { named } from "../../lib/a11y";
import type { ProjectSort, ProjectSummary } from "../../lib/projectsApi";
import { useStore } from "../../store";
import { documentApi } from "../canvas/canvasApi";
import { openProjectCanvas, useCanvasAvailability } from "../canvas/canvasStore";
import { useCreate } from "../create/createStore";
import { dayOf, useCover } from "./cover";
import CoverPicture from "./CoverPicture";
import { grouped, ringOf } from "./projectsLogic";
import { useProjects } from "./projectStore";
import { Ring } from "./ProjectSwitcher";

const SORTS: ProjectSort[] = ["opened", "changed", "created", "name"];
const VIEW_KEY = "art-studio:projects-view";
type View = "grid" | "list";

const keptView = (): View => {
  try { return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "grid"; } catch { return "grid"; }
};

/** The name of a project being typed: Enter or leaving the box keeps it, Escape leaves the name as it was. */
function RenameField({ project }: { project: ProjectSummary }) {
  const { t } = useTranslation();
  const store = useProjects.getState();
  const [name, setName] = useState(project.name);
  const keep = () => {
    const typed = name.trim();
    if (!typed || typed === project.name) return store.set({ renaming: null });
    void store.rename(project.id, typed);
  };
  return (
    <input className="cr-input" autoFocus value={name} aria-label={t("projects.renameOf", { name: project.name })} onChange={(event) => setName(event.target.value)} onBlur={keep}
      onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); else if (event.key === "Escape") { event.stopPropagation(); store.set({ renaming: null }); } }} />
  );
}

function Card({ project, view, canvasAvailable }: { project: ProjectSummary; view: View; canvasAvailable: boolean }) {
  const { t, i18n } = useTranslation();
  const store = useProjects.getState();
  const current = useProjects((s) => s.current?.id === project.id);
  const renaming = useProjects((s) => s.renaming === project.id);
  const tasks = useCreate((s) => s.tasks);
  const setSection = useStore((s) => s.setSection);
  const cover = useCover(project.id, !project.broken, project.running);
  const [documents, setDocuments] = useState<string[] | null>(null);
  const [listing, setListing] = useState(false);
  const [documentError, setDocumentError] = useState<string | null>(null);
  const busy = project.running > 0;
  const open = () => void store.open(project.id).then((opened) => { if (opened) setSection("create"); });
  const toggleDocuments = async () => {
    if (documents !== null) { setDocuments(null); return; }
    setListing(true);
    setDocumentError(null);
    try { setDocuments(await documentApi.projectDocuments(project.id)); }
    catch (error) { setDocumentError(error instanceof Error ? error.message : String(error)); }
    finally { setListing(false); }
  };
  if (project.broken) {
    return (
      <li className={`pj-card ${view} broken`}>
        <div className="pj-cover"><TriangleAlert size={22} aria-hidden="true" /></div>
        <div className="pj-card-text">
          <b>{t("projects.broken.title", { id: project.id })}</b>
          <p>{project.broken.detail} <span className="mono">({project.broken.code})</span></p>
          <button type="button" className="cr-chip cr-small" onClick={() => void store.remove(project.id)}><Trash2 size={14} />{t("projects.broken.toBin")}</button>
        </div>
      </li>
    );
  }
  return (
    <li className={`pj-card ${view}${current ? " current" : ""}`}>
      <button type="button" className="pj-cover" aria-label={t("projects.openNamed", { name: project.name })} onClick={open}>
        <CoverPicture cover={cover} />
      </button>
      <div className="pj-card-text">
        {renaming
          ? <RenameField project={project} />
          : <button type="button" className="pj-card-name" onClick={open}>{project.name}</button>}
        <div className="pj-card-line">
          {busy && <Ring pct={ringOf(project.id, tasks)} label={t("projects.running", { count: project.running })} />}
          {busy && <span>{t("projects.running", { count: project.running })}</span>}
          <span>{t("projects.openedOn", { date: dayOf(project.opened_at, i18n.language) })}</span>
          <button type="button" className="pj-link" aria-label={t("projects.boards.openNamed", { name: project.name, count: project.boards })}
            onClick={() => void store.openBoards(project.id)}>
            {t("projects.boards.count", { count: project.boards })}
          </button>
          {canvasAvailable && <button type="button" className="pj-link" aria-expanded={documents !== null} disabled={listing}
            onClick={() => void toggleDocuments()}>{t("canvas.projectDocuments")}</button>}
          {current && <span className="pj-now">{t("projects.switcher.current")}</span>}
        </div>
        {canvasAvailable && listing && <p role="status">{t("canvas.opening")}</p>}
        {canvasAvailable && documentError && <p role="alert">{t("canvas.projectLoadFailed", { detail: documentError })}</p>}
        {canvasAvailable && documents !== null && (documents.length === 0
          ? <p>{t("canvas.noDocuments")}</p>
          : <ul aria-label={t("canvas.projectDocuments")}>{documents.map((id) => (
            <li key={id}><button type="button" className="pj-link" onClick={() => {
              void store.open(project.id).then((opened) => { if (opened) openProjectCanvas(project.id, id); });
            }}>{id}</button></li>
          ))}</ul>)}
      </div>
      <div className="pj-card-acts">
        <button type="button" className="pj-x" aria-pressed={project.pinned} {...named(t(project.pinned ? "projects.unpin" : "projects.pin"))} onClick={() => void store.pin(project.id, !project.pinned)}>
          {project.pinned ? <PinOff size={15} /> : <Pin size={15} />}
        </button>
        <button type="button" className="pj-x" {...named(t("projects.rename"))} onClick={() => store.set({ renaming: project.id })}><Pencil size={15} /></button>
        <button type="button" className="pj-x" {...named(t("projects.duplicate"))} onClick={() => void store.duplicate(project.id)}><Copy size={15} /></button>
        <button type="button" className="pj-x" {...named(t("projects.export"))} onClick={() => void store.exportTo(project.id)}><Download size={15} /></button>
        <button type="button" className="pj-x" disabled={busy} {...named(busy ? t("projects.deleteBusy") : t("projects.delete"))} onClick={() => void store.remove(project.id)}><Trash2 size={15} /></button>
      </div>
    </li>
  );
}

/** Every project: search by name, sort, grid or list, the groups pinned, today, this week and earlier; a new one, and one brought from a file. */
export default function ProjectsPage() {
  const { t } = useTranslation();
  const canvasAvailable = useCanvasAvailability();
  const projects = useProjects((s) => s.projects);
  const total = useProjects((s) => s.total);
  const listed = useProjects((s) => s.listed);
  const listError = useProjects((s) => s.listError);
  const query = useProjects((s) => s.query);
  const sort = useProjects((s) => s.sort);
  const setSection = useStore((s) => s.setSection);
  const store = useProjects.getState();
  const [view, setView] = useState<View>(keptView);
  const [importing, setImporting] = useState(false);
  const [path, setPath] = useState("");
  useEffect(() => {
    void useProjects.getState().refresh();
    // the search belongs to the page: the switcher and Home list every project
    return () => { if (useProjects.getState().query) useProjects.getState().setQuery(""); };
  }, []);
  const pickView = (next: View) => {
    setView(next);
    try { localStorage.setItem(VIEW_KEY, next); } catch (problem) { console.warn("[projects] the view of the page was not kept:", problem); }
  };
  const bring = async () => {
    if (!path.trim()) return;
    if (await store.importFrom(path)) {
      setPath("");
      setImporting(false);
    }
  };
  return (
    <div className="pj-page">
      <div className="pj-page-head">
        <button type="button" className="cr-chip cr-small" onClick={() => store.set({ page: false })}><ArrowLeft size={14} />{t("projects.toHome")}</button>
        <h1>{t("projects.title")}</h1>
        {listed && <span className="pj-muted mono">{t("projects.count", { count: total })}</span>}
        <span className="cr-grow" />
        <label className="pj-search">
          <Search size={15} aria-hidden="true" />
          <input value={query} placeholder={t("projects.search")} aria-label={t("projects.search")} onChange={(event) => store.setQuery(event.target.value)} />
        </label>
        <span className="cr-seg" role="group" aria-label={t("projects.sort.label")}>
          {SORTS.map((one) => <button key={one} type="button" className={sort === one ? "on" : ""} aria-pressed={sort === one} onClick={() => store.setSort(one)}>{t(`projects.sort.${one}`)}</button>)}
        </span>
        <span className="cr-seg" role="group" aria-label={t("projects.view.label")}>
          <button type="button" className={view === "grid" ? "on" : ""} aria-pressed={view === "grid"} {...named(t("projects.view.grid"))} onClick={() => pickView("grid")}><LayoutGrid size={15} /></button>
          <button type="button" className={view === "list" ? "on" : ""} aria-pressed={view === "list"} {...named(t("projects.view.list"))} onClick={() => pickView("list")}><List size={15} /></button>
        </span>
        <button type="button" className="cr-chip cr-small" aria-expanded={importing} onClick={() => setImporting(!importing)}><FolderInput size={14} />{t("projects.import.open")}</button>
        <button type="button" className="cr-chip cr-small pj-accent" onClick={() => void store.createProject().then((made) => { if (made) setSection("create"); })}><FolderPlus size={14} />{t("projects.new")}</button>
      </div>
      {importing && (
        <form className="pj-import" onSubmit={(event) => { event.preventDefault(); void bring(); }}>
          <input className="cr-input mono" autoFocus value={path} placeholder={t("projects.import.placeholder")} aria-label={t("projects.import.label")} onChange={(event) => setPath(event.target.value)} />
          <button type="submit" className="cr-chip" disabled={!path.trim()}>{t("projects.import.run")}</button>
          <p className="pj-muted">{t("projects.import.hint")}</p>
        </form>
      )}
      {listError && <div className="pj-fail" role="alert">{t("projects.listFailed", { detail: listError })} <button type="button" className="pj-link" onClick={() => void store.refresh()}>{t("projects.save.retry")}</button></div>}
      {listed && !listError && projects.length === 0 && (query.trim()
        ? <p className="pj-empty">{t("projects.nothingFor", { text: query.trim() })} <button type="button" className="pj-link" onClick={() => store.setQuery("")}>{t("projects.clearSearch")}</button></p>
        : (
          <div className="pj-empty">
            <p>{t("projects.emptyAbout")}</p>
            <button type="button" className="cr-chip pj-accent" onClick={() => void store.createProject().then((made) => { if (made) setSection("create"); })}><FolderPlus size={14} />{t("projects.new")}</button>
          </div>
        ))}
      <div className="pj-groups">
        {grouped(projects).map(({ group, items }) => (
          <section key={group} aria-label={t(`projects.groups.${group}`)}>
            <h2 className="cr-kick">{t(`projects.groups.${group}`)}</h2>
            <ul className={`pj-cards ${view}`}>{items.map((project) => <Card key={project.id} project={project} view={view} canvasAvailable={canvasAvailable} />)}</ul>
          </section>
        ))}
      </div>
    </div>
  );
}
