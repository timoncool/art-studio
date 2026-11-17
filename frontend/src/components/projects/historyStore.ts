import { create } from "zustand";
import { ArtError } from "../../lib/art";
import { projectsApi, type HistoryItem } from "../../lib/projectsApi";
import { currentProjectId } from "./current";

type HistoryState = {
  /** The latest prompts of the project the window works in, or of all work outside one; newest first. */
  items: HistoryItem[];
  /** Why the history could not be read, in the service's words with its code; null once it is read. */
  error: string | null;
  /** Why the service could not keep the prompt of the last launch, with its code; null when it kept it. */
  unrecorded: string | null;
  /** Reads the history of the current project again. */
  refresh: () => Promise<void>;
  /** What the service said of the prompt of a launch: nothing when it kept it, else why not. */
  recorded: (problem: { code: string; detail: string } | undefined) => void;
};

let asked = 0;

const detailOf = (problem: unknown): string =>
  problem instanceof ArtError ? `${problem.message} (${problem.code})` : problem instanceof Error ? problem.message : String(problem);

/** The prompt history the field walks with Alt+Up and Alt+Down: the service keeps it, the latest hundred. */
export const usePromptHistory = create<HistoryState>((set) => ({
  items: [],
  error: null,
  unrecorded: null,
  refresh: async () => {
    const mine = ++asked;
    try {
      const { history } = await projectsApi.history({ project: currentProjectId() ?? undefined });
      if (mine === asked) set({ items: history, error: null });
    } catch (problem) {
      if (mine === asked) set({ error: detailOf(problem) });
    }
  },
  recorded: (problem) => set({ unrecorded: problem ? `${problem.detail} (${problem.code})` : null }),
}));

/** The prompts of the history as the field steps through them. */
export const historyEntries = (): string[] => usePromptHistory.getState().items.map((item) => item.prompt);
