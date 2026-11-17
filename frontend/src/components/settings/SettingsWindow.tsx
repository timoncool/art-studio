import SettingsModal from "./SettingsModal";
import ProxySection from "../ProxySection";
import AgentPanel from "../AgentPanel";
import OpenRouterKey from "../OpenRouterKey";
import ModelsSection from "../setup/ModelsSection";
import PresetsSection from "../setup/PresetsSection";

/** The settings window with the sections that live next to their own state; loaded the first time it opens. */
export default function SettingsWindow({ target, request, onClose }: { target: string; request: number; onClose: () => void }) {
  return (
    <SettingsModal target={target} request={request} onClose={onClose}
      panes={{ models: <><PresetsSection /><ModelsSection /></>, cloud: <div data-settings-part="key" className="max-w-2xl"><OpenRouterKey /></div>, network: <ProxySection />, agent: <AgentPanel /> }} />
  );
}
