import { create } from "zustand";

export type PromptView = "text" | "frame";

type PromptUi = {
  view: PromptView;
  avoidOpen: boolean;
  guideOpen: boolean;
  /** Set when the dice failed; shown beside the field until the next try or a typed letter. */
  diceError: string | null;
  setView: (view: PromptView) => void;
  toggleAvoid: () => void;
  openAvoid: () => void;
  toggleGuide: () => void;
  closeGuide: () => void;
  setDiceError: (text: string | null) => void;
};

export const usePromptUi = create<PromptUi>((set) => ({
  view: "text",
  avoidOpen: false,
  guideOpen: false,
  diceError: null,
  setView: (view) => set({ view }),
  toggleAvoid: () => set((state) => ({ avoidOpen: !state.avoidOpen })),
  openAvoid: () => set({ avoidOpen: true }),
  toggleGuide: () => set((state) => ({ guideOpen: !state.guideOpen })),
  closeGuide: () => set({ guideOpen: false }),
  setDiceError: (diceError) => set({ diceError }),
}));
