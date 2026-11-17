import type { ProjectGroup, ProjectSummary } from "../../lib/projectsApi";

export const GROUPS: ProjectGroup[] = ["pinned", "today", "week", "earlier"];

export type Grouped = { group: ProjectGroup; items: ProjectSummary[] };

/** The list as the page shows it: the service's groups in their order, each with its projects in the service's order; a group with nothing is left out. */
export function grouped(projects: ProjectSummary[]): Grouped[] {
  return GROUPS.map((group) => ({ group, items: projects.filter((one) => one.group === group) })).filter((one) => one.items.length > 0);
}

const words = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);

/** Whether every word typed is in the project's name, whatever the case. */
export function nameMatches(name: string, query: string): boolean {
  const lower = name.toLowerCase();
  return words(query).every((word) => lower.includes(word));
}

export type SwitcherRow = { project: ProjectSummary; part: "open" | "recent" };

/**
 * The rows of the Ctrl+P switcher: the projects whose pictures are being made first, then the rest as the service
 * ordered them (pinned, then by when they were opened). A project that does not open is listed last in its part and
 * cannot be picked; the text narrows both parts.
 */
export function switcherRows(projects: ProjectSummary[], query: string, limit = 12): SwitcherRow[] {
  const found = projects.filter((one) => nameMatches(one.name, query));
  const usable = (one: ProjectSummary) => (one.broken ? 1 : 0);
  const open = found.filter((one) => one.running > 0);
  const recent = found.filter((one) => one.running === 0).sort((a, b) => usable(a) - usable(b));
  return [...open.map((project): SwitcherRow => ({ project, part: "open" })), ...recent.slice(0, Math.max(0, limit - open.length)).map((project): SwitcherRow => ({ project, part: "recent" }))];
}

/** The row the arrows land on, given which rows cannot be picked: the ends do not wrap, and a blocked row is stepped over. */
export function stepOver(blocked: boolean[], at: number, by: 1 | -1): number {
  for (let next = at + by; next >= 0 && next < blocked.length; next += by) {
    if (!blocked[next]) return next;
  }
  return at;
}

type Followed = { project?: string | null; units: { status: string; pct: number }[] };

/**
 * How far the pictures of a project are, 0 to 100, counted over the tasks this window follows; null when the window
 * follows none of them (they were started elsewhere), so the ring turns without a number.
 */
export function ringOf(pid: string, tasks: Followed[]): number | null {
  const units = tasks.filter((task) => task.project === pid).flatMap((task) => task.units).filter((unit) => unit.status === "queued" || unit.status === "running");
  if (units.length === 0) return null;
  return Math.round(units.reduce((sum, unit) => sum + unit.pct, 0) / units.length);
}

/** How many pictures of a project are being made: the service's count, or the pictures this window follows when it knows of more. */
export function runningOf(pid: string, projects: ProjectSummary[], tasks: Followed[]): number {
  const summary = projects.find((one) => one.id === pid);
  const listed = summary ? summary.running : 0;
  const here = tasks.filter((task) => task.project === pid).flatMap((task) => task.units).filter((unit) => unit.status === "queued" || unit.status === "running").length;
  return Math.max(listed, here);
}

const NAME_MAX = 60;

/** The name of a project started from a prompt: its first words, cut at a word within the limit; empty for an empty prompt, and the service then numbers the project. */
export function nameFromPrompt(prompt: string): string {
  const text = prompt.replace(/\s+/g, " ").trim();
  if (text.length <= NAME_MAX) return text;
  const cut = text.slice(0, NAME_MAX);
  const space = cut.lastIndexOf(" ");
  return (space > NAME_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:]+$/, "");
}

/** The projects Home shows under "Continue": the one to continue first, then the service's order; those that do not open are left to the page. */
export function continueCards(projects: ProjectSummary[], resume: string | null, limit = 8): ProjectSummary[] {
  const opening = projects.filter((one) => !one.broken);
  const first = opening.find((one) => one.id === resume);
  return (first ? [first, ...opening.filter((one) => one !== first)] : opening).slice(0, limit);
}

/** The words of the kicker of Home by the mode the studio runs in. */
export function modeKicker(runMode: string | undefined): "local" | "cloud" | "mixed" {
  return runMode === "cloud" ? "cloud" : runMode === "mixed" ? "mixed" : "local";
}
