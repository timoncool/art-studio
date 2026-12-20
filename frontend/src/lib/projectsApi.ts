import { BASE, WINDOW_ID } from "./api";
import { ArtError } from "./art";

export type ProjectGroup = "pinned" | "today" | "week" | "earlier";
export type ProjectSort = "opened" | "changed" | "created" | "name";
/** A project as the list answers it (`Summary` of `projects/model.rs`); a broken one carries the code and what to do. */
export type ProjectSummary = {
  is_canvas_storage?: boolean;
  id: string; name: string; created_at: number; opened_at: number; changed_at: number; pinned: boolean; revision: number;
  boards: number; group: ProjectGroup;
  /** How many pictures of the project are queued or being made. */
  running: number;
  broken?: { code: string; detail: string };
};
export type ProjectListing = { projects: ProjectSummary[]; total: number; continue: string | null };
export type HistoryItem = { prompt: string; at: number };
export type Board = { id: string; name: string; works: string[] };
/** A whole project (`Shown` of `projects/model.rs`); `settings` are the form values it overrides. */
export type Project = {
  id: string; version: number; name: string; created_at: number; opened_at: number; changed_at: number; pinned: boolean;
  settings: Record<string, unknown>; prompt_history: HistoryItem[]; boards: Board[]; revision: number; author: string;
};
export type Brought = { project: Project; works: number; missing: string[] };

/** A save made on a state someone else saved over: the revision the project is at and who saved it. */
export class ProjectChangedError extends ArtError {
  revision: number;
  changedBy: string | null;
  constructor(detail: string, revision: number, changedBy: string | null) {
    super("project_changed", detail, {});
    this.name = "ProjectChangedError";
    this.revision = revision;
    this.changedBy = changedBy;
  }
}

type Refused = { error?: string; detail?: string; revision?: number; changed_by?: string | null };

async function send<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, extra: Record<string, string> = {}, keepalive = false): Promise<T> {
  const headers = new Headers({ "x-art-window": WINDOW_ID, ...extra });
  if (body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetch(BASE + path, { method, headers, keepalive, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) {
    let refused: Refused;
    try { refused = JSON.parse(text) as Refused; } catch { refused = { detail: text }; }
    const detail = refused.detail ?? text;
    if (refused.error === "project_changed") throw new ProjectChangedError(detail, refused.revision ?? 0, refused.changed_by ?? null);
    throw new ArtError(refused.error ?? `http_${response.status}`, detail, {});
  }
  return JSON.parse(text) as T;
}

const at = (pid: string) => `/projects/${encodeURIComponent(pid)}`;
const asked = (query: Record<string, string | number | undefined>) => {
  const given = Object.entries(query).filter(([, value]) => value !== undefined && value !== "").map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`);
  return given.length ? `?${given.join("&")}` : "";
};

/** The set of models the catalogue of families offers (`SetView` of `families/view.rs`), as far as Home reads it. */
export type FamilySet = {
  id: string; name: string; role: string; role_text: string; for_gb: { from: number; with_swap_from: number };
  recommended: boolean; complete: boolean; missing_bytes: number;
};
export type FamiliesOverview = { recommended_set: string | null; vram_bytes: number; sets: FamilySet[] };

export const projectsApi = {
  list: (query: { q?: string; sort?: ProjectSort; limit?: number } = {}) => send<ProjectListing>("GET", `/projects${asked(query)}`),
  create: (name?: string) => send<Project>("POST", "/projects", name ? { name } : {}),
  get: (pid: string) => send<Project>("GET", at(pid)),
  /** Stamps the time the project was opened; its revision stays. */
  open: (pid: string) => send<Project>("POST", `${at(pid)}/open`, {}),
  /** The autosave: the settings as a whole, on the revision this window read; refused with `ProjectChangedError` when someone else saved after it. */
  save: (pid: string, change: { name?: string; settings?: Record<string, unknown> }, revision: number) => send<Project>("PUT", at(pid), change, { "x-project-rev": String(revision) }),
  patch: (pid: string, change: { name?: string; pinned?: boolean }) => send<Project>("PATCH", at(pid), change),
  remove: (pid: string, keepalive = false) => send<{ deleted: string }>("DELETE", at(pid), undefined, {}, keepalive),
  restore: (pid: string) => send<Project>("POST", `${at(pid)}/restore`, {}),
  duplicate: (pid: string) => send<Brought>("POST", `${at(pid)}/duplicate`, {}),
  /** `path` is a full path of the file to write, or of a folder to write `<pid>.art-project.zip` into. */
  exportTo: (pid: string, path: string) => send<{ path: string }>("POST", `${at(pid)}/export`, { path }),
  importFrom: (path: string) => send<Brought>("POST", "/projects/import", { path }),
  boardCreate: (pid: string, name: string, works: string[] = []) => send<{ board: Board; project: Project }>("POST", `${at(pid)}/boards`, { name, works }),
  boardUpdate: (pid: string, board: string, change: { name?: string; add?: string[]; remove?: string[]; order?: string[] }) =>
    send<Project>("PATCH", `${at(pid)}/boards/${encodeURIComponent(board)}`, change),
  boardDelete: (pid: string, board: string) => send<Project>("DELETE", `${at(pid)}/boards/${encodeURIComponent(board)}`),
  /** The latest prompts, newest first: of one project, or of all work. */
  history: (query: { project?: string; q?: string; limit?: number } = {}) => send<{ history: HistoryItem[]; kept: number }>("GET", `/prompts/history${asked(query)}`),
  families: () => send<FamiliesOverview>("GET", "/families"),
  /** Downloads everything a set is missing as one job of the downloader; `installed` when nothing is missing. */
  installSet: (set: string) => send<{ installed?: boolean; bytes?: number; free_bytes?: number | null }>("POST", "/families/install", { set }),
};
