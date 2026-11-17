import { create } from "zustand";
import type { RailChoice } from "./headerLevels";
import type { HelpTopicId } from "./helpTopics";

const RAIL_KEY = "art-studio:rail";
const HINTS_KEY = "art-studio:hints";

function kept(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch (problem) {
    console.error(`[ERROR] ${key} could not be read:`, problem);
    return null;
  }
}

function keep(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch (problem) {
    console.error(`[ERROR] ${key} could not be kept:`, problem);
  }
}

const railChoice = (): RailChoice => {
  const value = kept(RAIL_KEY);
  return value === "words" || value === "icons" ? value : "auto";
};

/** Shows or hides every "?" of the window: the mark on the page, read by the style sheet. */
export function applyHints(on: boolean): void {
  document.documentElement.dataset.hints = on ? "on" : "off";
}

type State = {
  /** The help panel beside the work: open or not, the topic shown (null: the list) and what is searched for. */
  helpOpen: boolean;
  helpTopic: HelpTopicId | null;
  helpQuery: string;
  openHelp: (topic?: HelpTopicId | null) => void;
  closeHelp: () => void;
  setHelpOpen: (open: boolean) => void;
  setHelpTopic: (topic: HelpTopicId | null) => void;
  setHelpQuery: (query: string) => void;
  rail: RailChoice;
  setRail: (rail: RailChoice) => void;
  /** Help mode: whether the "?" marks are shown. */
  hints: boolean;
  setHints: (on: boolean) => void;
  /** Counts the asks to open the journal of the header, so asking twice opens it twice. */
  journalAsked: number;
  askJournal: () => void;
  /** When the journal was last looked at: its errors after this moment are the unseen ones. */
  journalSeenAt: number;
  markJournalSeen: () => void;
  /** The width of the window's header in CSS pixels, which the interface scale narrows; null until it is measured. */
  width: number | null;
  setWidth: (width: number) => void;
};

export const useFrame = create<State>((set) => ({
  helpOpen: false,
  helpTopic: null,
  helpQuery: "",
  openHelp: (topic = null) => set((s) => ({ helpOpen: true, helpTopic: topic ?? s.helpTopic, helpQuery: topic ? "" : s.helpQuery })),
  closeHelp: () => set({ helpOpen: false }),
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  setHelpTopic: (helpTopic) => set({ helpTopic }),
  setHelpQuery: (helpQuery) => set({ helpQuery }),
  rail: railChoice(),
  setRail: (rail) => {
    keep(RAIL_KEY, rail);
    set({ rail });
  },
  hints: kept(HINTS_KEY) !== "off",
  setHints: (hints) => {
    keep(HINTS_KEY, hints ? "on" : "off");
    applyHints(hints);
    set({ hints });
  },
  journalAsked: 0,
  askJournal: () => set((s) => ({ journalAsked: s.journalAsked + 1 })),
  journalSeenAt: Date.now(),
  markJournalSeen: () => set({ journalSeenAt: Date.now() }),
  width: null,
  setWidth: (width) => set((s) => (s.width === width ? {} : { width })),
}));
