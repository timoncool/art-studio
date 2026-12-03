import { useEffect } from "react";
import { create } from "zustand";
import { registerPanel, useLayouts, type PanelGeometry } from "../../lib/layouts";
import { useFrame } from "../../lib/frame";
import { useCreate } from "../create/createStore";

const settingsId = "create.settings";
const placementKey = `fl:${settingsId}:on`;
const positionKey = `fl:${settingsId}:pos`;

function readSettingsGeometry(): PanelGeometry {
  const placement = localStorage.getItem(placementKey) === "1" ? "floating" : "dock";
  const saved = localStorage.getItem(positionKey);
  if (saved === null) return { placement };
  try {
    const { x, y } = JSON.parse(saved) as PanelGeometry;
    if ((x !== undefined && !Number.isFinite(x)) || (y !== undefined && !Number.isFinite(y))) {
      throw new Error("invalid Settings floating coordinates");
    }
    return { placement, x, y };
  } catch (problem) {
    console.error("[ERROR] the Settings floating position could not be read:", problem);
    return { placement };
  }
}

export const useSettingsGeometry = create<{ geometry: PanelGeometry; write: (geometry: PanelGeometry) => void }>((set) => ({
  geometry: readSettingsGeometry(),
  write: ({ placement, x, y }) => {
    if (placement === undefined) localStorage.removeItem(placementKey);
    else localStorage.setItem(placementKey, placement === "floating" ? "1" : "0");
    if (x === undefined && y === undefined) localStorage.removeItem(positionKey);
    else localStorage.setItem(positionKey, JSON.stringify({ x, y }));
    set({ geometry: { placement, x, y } });
  },
}));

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
        id: settingsId,
        read: () => useCreate.getState().panelOpen,
        write: (open) => useCreate.getState().set({ panelOpen: open }),
        readGeometry: () => useSettingsGeometry.getState().geometry,
        writeGeometry: useSettingsGeometry.getState().write,
        subscribe: (changed) => {
          const stopOpen = useCreate.subscribe((now, before) => { if (now.panelOpen !== before.panelOpen) changed(); });
          const stopGeometry = useSettingsGeometry.subscribe(changed);
          return () => { stopOpen(); stopGeometry(); };
        },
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
