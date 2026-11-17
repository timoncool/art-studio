import { create } from "zustand";

export type PromptView = "text" | "frame";

type PromptUi = {
  view: PromptView;
  avoidOpen: boolean;
  guideOpen: boolean;
  /** Set when the dice failed; shown under the field until the next try. */
  diceError: string | null;
  /** The dice put one of the program's own examples in because the studio gave no prompt; `diceError` says why. */
  diceBundled: boolean;
  /** Set when the browser refused to edit the text; shown under the field until the next edit. */
  editRefused: boolean;
  /** The text a whole-prompt replacement (clear, dice, guide example) put aside, so "Undo" can bring it back. */
  undo: { text: string; id: number } | null;
  /** Counts the requests to show where the prompt is refused: the field selects the marked place on each. */
  faultAsk: number;
  askFault: () => void;
  openAvoid: () => void;
  setView: (view: PromptView) => void;
  toggleAvoid: () => void;
  toggleGuide: () => void;
  closeGuide: () => void;
  setDiceError: (text: string | null, bundled?: boolean) => void;
  setEditRefused: (refused: boolean) => void;
  offerUndo: (text: string) => void;
  dropUndo: () => void;
};

export const UNDO_MS = 8000;

let offers = 0;
let expiry: ReturnType<typeof setTimeout> | undefined;

export const usePromptUi = create<PromptUi>((set) => ({
  view: "text",
  avoidOpen: false,
  guideOpen: false,
  diceError: null,
  diceBundled: false,
  editRefused: false,
  undo: null,
  faultAsk: 0,
  askFault: () => set((state) => ({ faultAsk: state.faultAsk + 1 })),
  openAvoid: () => set({ avoidOpen: true }),
  setView: (view) => set({ view }),
  toggleAvoid: () => set((state) => ({ avoidOpen: !state.avoidOpen })),
  toggleGuide: () => set((state) => ({ guideOpen: !state.guideOpen })),
  closeGuide: () => set({ guideOpen: false }),
  setDiceError: (diceError, bundled = false) => set({ diceError, diceBundled: diceError !== null && bundled }),
  setEditRefused: (editRefused) => set({ editRefused }),
  offerUndo: (text) => {
    clearTimeout(expiry);
    set({ undo: { text, id: (offers += 1) } });
    expiry = setTimeout(() => set({ undo: null }), UNDO_MS);
  },
  dropUndo: () => {
    clearTimeout(expiry);
    set({ undo: null });
  },
}));
