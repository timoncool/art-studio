import { createRoot } from "react-dom/client";
import { ASSETS_CHANGED } from "../../../../lib/mcpBridge";
import { heard } from "../../../../lib/keyStore";
import { useCreate } from "../../createStore";
import { useSwitchNotice } from "../../modelSwitch";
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
  const follow = (model: ReturnType<typeof modelOf>) => {
    const change = useLora.getState().applyModel(model);
    if (change) useSwitchNotice.getState().join(change);
  };
  follow(modelOf(useCreate.getState()));
  // a model switch of the form reaches the stack through `onModelSwitch`; this is a list of models read again
  useCreate.subscribe((state, before) => {
    if (state.models !== before.models && (state.modelId === before.modelId || before.modelId === null)) follow(modelOf(state));
  });
  // a LoRA added, installed or removed anywhere (the Models screen, another window, an agent) is an assets notice
  window.addEventListener(ASSETS_CHANGED, () => void useLora.getState().load());
  window.addEventListener("keydown", (event) => {
    if (!heard(event, "prompt-lora") || document.querySelector('[aria-modal="true"]')) return;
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
