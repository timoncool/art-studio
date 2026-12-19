import SettingsModal from "./SettingsModal";
import CloudEstimates from "./CloudEstimates";
import ProxySection from "../ProxySection";
import NetworkMode from "./NetworkMode";
import { MachineCheck } from "./EnginesSection";
import AgentPanel from "../AgentPanel";
import OpenRouterKey from "../OpenRouterKey";
import ModelsSection from "../setup/ModelsSection";
import PresetsSection from "../setup/PresetsSection";
import MemorySection from "./MemorySection";

/** The settings window with its panes; loaded when the window is first opened. */
export default function SettingsHost({ target, request, managePartFocus, onDialog, onClose }: {
  target: string;
  request: number;
  managePartFocus?: boolean;
  onDialog?: (dialog: HTMLDivElement | null) => void;
  onClose: () => void;
}) {
  return (
    <SettingsModal target={target} request={request} managePartFocus={managePartFocus} onDialog={onDialog} onClose={onClose}
      panes={{ models: <><PresetsSection /><ModelsSection /><MemorySection /><MachineCheck /></>, cloud: <div data-settings-part="key" className="max-w-2xl"><OpenRouterKey /><CloudEstimates /></div>, network: <><NetworkMode /><ProxySection /></>, agent: <AgentPanel /> }} />
  );
}
