import { useEffect } from "react";
import { registerPanel, useLayouts } from "../../lib/layouts";
import { useFrame } from "../../lib/frame";
import { useCreate } from "../create/createStore";

/** Gives the layouts the panels of the window: the task strip and the settings of Create, and the help. Their stores
 * live for the whole session, so a layout opens and closes them from any section. */
export function useFramePanels(): void {
  useEffect(() => {
    const stops = [
      registerPanel({
        id: "create.tasks",
        read: () => useCreate.getState().tasksOpen,
        write: (open) => { if (useCreate.getState().tasksOpen !== open) useCreate.getState().toggleTasks(); },
        subscribe: (changed) => useCreate.subscribe((now, before) => { if (now.tasksOpen !== before.tasksOpen) changed(); }),
      }),
      registerPanel({
        id: "create.settings",
        read: () => useCreate.getState().panelOpen,
        write: (open) => useCreate.getState().set({ panelOpen: open }),
        subscribe: (changed) => useCreate.subscribe((now, before) => { if (now.panelOpen !== before.panelOpen) changed(); }),
      }),
      registerPanel({
        id: "help",
        read: () => useFrame.getState().helpOpen,
        write: (open) => useFrame.getState().setHelpOpen(open),
        subscribe: (changed) => useFrame.subscribe((now, before) => { if (now.helpOpen !== before.helpOpen) changed(); }),
      }),
    ];
    useLayouts.getState().restore();
    return () => stops.forEach((stop) => stop());
  }, []);
}
