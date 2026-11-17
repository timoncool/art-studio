import { createRoot } from "react-dom/client";
import { WORKS_CHANGED, type ChangeNotice } from "../../../../lib/mcpBridge";
import { comboOf, SHORTCUTS } from "../../../../lib/shortcuts";
import { useCreate } from "../../createStore";
import Host from "./host";
import { useLora } from "./store";

let running = false;

const modelOf = (state: ReturnType<typeof useCreate.getState>) => state.models.find((card) => card.id === state.modelId);

/** Starts what lives beside the form's row: the list of LoRAs, the model watch, Alt+L and the host of the picker. */
export function start(): void {
  if (running) return;
  running = true;
  useLora.getState().loadRecent();
  void useLora.getState().load();
  useLora.getState().applyModel(modelOf(useCreate.getState()));
  useCreate.subscribe((state, before) => {
    if (state.modelId !== before.modelId || state.models !== before.models) useLora.getState().applyModel(modelOf(state));
  });
  window.addEventListener(WORKS_CHANGED, (event) => {
    if ((event as CustomEvent<ChangeNotice>).detail.changed === "assets") void useLora.getState().load();
  });
  window.addEventListener("keydown", (event) => {
    if (comboOf(event) !== SHORTCUTS.loraQuick || document.querySelector('[aria-modal="true"]')) return;
    if (!(event.target instanceof Element) || !event.target.matches(".cr-composer textarea")) return;
    if (modelOf(useCreate.getState())?.caps.lora !== true) return;
    event.preventDefault();
    useLora.getState().open(true);
  });
  const mount = document.createElement("div");
  mount.dataset.loraHost = "";
  document.body.appendChild(mount);
  createRoot(mount).render(<Host />);
}
