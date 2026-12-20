import { create } from "zustand";
import { journalApi, type JournalLine } from "./lib/api";

export type Stage = "boot" | "offline" | "failed" | "setup" | "ready";
export const SECTIONS = ["home", "create", "library", "editor", "models", "training", "scenarios", "plugins", "animations", "queue"] as const;
export type Section = (typeof SECTIONS)[number];
// a journal line of what the app does; agent is an agent's action over MCP; verb/noun/target are an agent's change in the window's words
export type Activity = { t: number; text: string; kind: "work" | "done" | "error" | "agent"; verb?: string; noun?: string; target?: string };

/** One hint of the status line: the keys (absent for a hint without keys) and what they do, already in the window's language. */
export type StatusKey = { keys?: string; label: string };

/** The header's line of work in progress; `said` is its part a screen reader hears, without the numbers that change every second. */
export type Live = { text: string; said: string; left: string | null; pct: number | null };

const SECTION_KEY = "art-studio:section";

const isSection = (value: string | null): value is Section => SECTIONS.some((s) => s === value);

function savedSection(): Section {
  try {
    const param = new URLSearchParams(location.search).get("section");
    if (isSection(param)) return param;
    const stored = localStorage.getItem(SECTION_KEY);
    if (stored === "home") return "create";
    return isSection(stored) ? stored : "create";
  } catch {
    return "create";
  }
}

type State = {
  stage: Stage;
  section: Section;
  progress: { stage: string; msg: string; pct: number | null; since: number; eta: number | null };   // eta is seconds left at the stage's own speed
  activities: Activity[];            // the journal of what the app does: the header status line, expanding into the log; kept by the server
  /** The window over the page that names the hub's section for notices: settings or news. */
  overlay: "settings" | "news" | null;
  setOverlay: (overlay: "settings" | "news" | null) => void;
  /** The keys a screen names in the status line for what it is doing now; null shows the window's own. */
  statusKeys: StatusKey[] | null;
  setStatusKeys: (keys: StatusKey[] | null) => void;
  setStage: (s: Stage) => void;
  setSection: (s: Section) => void;
  setProgress: (stage: string, msg: string, pct?: number | null) => void;
  /** What a screen is making right now, in the window's words: the header shows it instead of the idle line and it is not journalled. */
  live: Live | null;
  setLive: (live: Live | null) => void;
  pushActivity: (text: string, kind?: Activity["kind"]) => void;
  loadJournal: () => Promise<void>;
  clearJournal: () => Promise<void>;
};

const KEPT = 500;

function withActivity(list: Activity[], text: string, kind: Activity["kind"]): Activity[] | null {
  const clean = text.trim();
  if (!clean) return null;
  const last = list[list.length - 1];
  if (last && last.text === clean && last.kind === kind) return null;
  return [...list, { t: Date.now(), text: clean, kind }].slice(-KEPT);
}

const fromLine = (l: JournalLine): Activity => ({ t: l.at, text: l.text, kind: l.tone, ...(l.source === "agent" ? { verb: l.verb, noun: l.kind, target: l.target } : {}) });

function keep(text: string, kind: Activity["kind"]): void {
  journalApi.write(kind, text.trim()).catch((problem: unknown) => console.error("[ERROR] the journal did not take a line:", problem));
}

export const useStore = create<State>((set) => ({
  stage: "boot",
  section: savedSection(),
  progress: { stage: "", msg: "", pct: null, since: 0, eta: null },
  activities: [],
  overlay: null,
  setOverlay: (overlay) => set({ overlay }),
  statusKeys: null,
  setStatusKeys: (statusKeys) => set({ statusKeys }),
  setStage: (stage) => set({ stage }),
  live: null,
  setLive: (live) => set((s) => (s.live?.text === live?.text && s.live?.left === live?.left && s.live?.pct === live?.pct ? {} : { live })),
  setSection: (section) => {
    try { localStorage.setItem(SECTION_KEY, section); } catch { /* the section is only remembered where storage works */ }
    set({ section });
  },
  setProgress: (stage, msg, pct = null) => set((s) => {
    const restarted = stage !== s.progress.stage || (pct ?? 0) < (s.progress.pct ?? 0);
    const now = Date.now();
    const since = restarted ? now : s.progress.since;
    const spent = (now - since) / 1000;
    const eta = pct != null && pct >= 3 && pct < 99 && spent >= 5 ? Math.round((spent * (100 - pct)) / pct) : null;
    const progress = { stage, msg: msg || s.progress.msg, pct: pct ?? null, since, eta };
    const kind: Activity["kind"] = stage === "error" ? "error" : stage === "done" ? "done" : "work";
    const activities = withActivity(s.activities, msg || "", kind);
    if (activities) keep(msg, kind);
    return activities ? { progress, activities } : { progress };
  }),
  pushActivity: (text, kind = "work") => set((s) => {
    const activities = withActivity(s.activities, text || "", kind);
    if (activities) keep(text, kind);
    return activities ? { activities } : {};
  }),
  loadJournal: async () => {
    const lines = await journalApi.read();
    set({ activities: lines.map(fromLine) });
  },
  clearJournal: async () => {
    await journalApi.clear();
    set({ activities: [] });
  },
}));
