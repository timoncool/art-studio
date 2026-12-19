import { create } from "zustand";

/** Only one host mounts the editor of the active document: the viewer owns it while it edits a picture in place. */
export const useCanvasHost = create<{ viewer: boolean; setViewer(on: boolean): void }>((set) => ({
  viewer: false,
  setViewer: (viewer) => set({ viewer }),
}));
