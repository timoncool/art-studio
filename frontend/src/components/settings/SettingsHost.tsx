import SettingsModal from "./SettingsModal";
import ProxySection from "../ProxySection";
import NetworkMode from "./NetworkMode";
import { MachineCheck } from "./EnginesSection";
import AgentPanel from "../AgentPanel";
import OpenRouterKey from "../OpenRouterKey";
import ModelsSection from "../setup/ModelsSection";
import PresetsSection from "../setup/PresetsSection";
import MemorySection from "./MemorySection";

/** The settings window with its panes; loaded when the window is first opened. */
export default function SettingsHost({ target, request, onClose }: { target: string; request: number; onClose: () => void }) {
  return (
    <SettingsModal target={target} request={request} onClose={onClose}
      panes={{ models: <><PresetsSection /><ModelsSection /><MemorySection /><MachineCheck /></>, cloud: <div data-settings-part="key" className="max-w-2xl"><OpenRouterKey /></div>, network: <><NetworkMode /><ProxySection /></>, agent: <AgentPanel /> }} />
  );
}
