import { create } from "zustand";
import { projectsApi, type HistoryItem } from "../../lib/projectsApi";
import { currentProjectId } from "./current";

type HistoryState = {
  /** The latest prompts of the project the window works in, or of all work outside one; newest first. */
  items: HistoryItem[];
  /** Why the history could not be read, in the service's words; null once it is read. */
  error: string | null;
  /** Reads the history of the current project again. */
  refresh: () => Promise<void>;
};

let asked = 0;

/** The prompt history the field walks with Alt+Up and Alt+Down: the service keeps it, the latest hundred. */
export const usePromptHistory = create<HistoryState>((set) => ({
  items: [],
  error: null,
  refresh: async () => {
    const mine = ++asked;
    try {
      const { history } = await projectsApi.history({ project: currentProjectId() ?? undefined });
      if (mine === asked) set({ items: history, error: null });
    } catch (problem) {
      if (mine === asked) set({ error: problem instanceof Error ? problem.message : String(problem) });
    }
  },
}));

/** The prompts of the history as the field steps through them. */
export const historyEntries = (): string[] => usePromptHistory.getState().items.map((item) => item.prompt);
