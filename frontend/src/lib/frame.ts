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

/** Sent by the desktop shell when a second launch brings back the window it hid while work ran, with the place of that
 * work as its `detail`: the window then shows it. The shell names the same event (`RETURN_TO_TASK` of its `lib.rs`). */
export const RETURN_TO_TASK = "art:return-to-task";
/** Where the work the window is brought back to is shown: the queue for jobs, the models for a model download. */
export type ReturnPlace = "queue" | "models";

/** Shows the place of the work each time the shell brings the window back to the work that runs. */
export function followReturnToTask(show: (place: ReturnPlace) => void): () => void {
  const heard = (event: Event) => {
    const detail = event instanceof CustomEvent ? (event.detail as unknown) : undefined;
    if (detail === "queue" || detail === "models") show(detail);
    else console.error("[ERROR] the shell brought the window back to an unknown place:", detail);
  };
  window.addEventListener(RETURN_TO_TASK, heard);
  return () => window.removeEventListener(RETURN_TO_TASK, heard);
}

type State = {
  /** The help panel beside the work: open or not, the topic shown (null: the list) and what is searched for. */
  helpOpen: boolean;
  helpTopic: HelpTopicId | null;
  helpQuery: string;
  /** Set by an open the person asked for (F1, the header, the palette, a panel's "?"), so the panel puts focus in
   * its search once; a layout that opens the panel leaves focus where it is. */
  helpFocus: boolean;
  openHelp: (topic?: HelpTopicId | null) => void;
  closeHelp: () => void;
  toggleHelp: () => void;
  /** Opens or closes the panel for a layout: never takes focus. */
  setHelpOpen: (open: boolean) => void;
  helpFocused: () => void;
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

export const useFrame = create<State>((set, get) => ({
  helpOpen: false,
  helpTopic: null,
  helpQuery: "",
  helpFocus: false,
  openHelp: (topic = null) => set((s) => ({ helpOpen: true, helpFocus: true, helpTopic: topic ?? s.helpTopic, helpQuery: topic ? "" : s.helpQuery })),
  closeHelp: () => set({ helpOpen: false, helpFocus: false }),
  toggleHelp: () => (get().helpOpen ? get().closeHelp() : get().openHelp()),
  setHelpOpen: (helpOpen) => set({ helpOpen, helpFocus: false }),
  helpFocused: () => set({ helpFocus: false }),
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
