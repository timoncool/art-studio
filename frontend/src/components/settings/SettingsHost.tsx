import { ArrowRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useStore } from "../../store";
import { RECOMMENDED, useModels } from "../models/modelsStore";
import SettingsModal from "./SettingsModal";
import CloudRouting from "./CloudRouting";
import CloudEstimates from "./CloudEstimates";
import ProxySection from "../ProxySection";
import NetworkMode from "./NetworkMode";
import { MachineCheck } from "./EnginesSection";
import AgentPanel from "../AgentPanel";
import { openOpenRouterAssistant } from "../../lib/assistant";
import OpenRouterKey from "../OpenRouterKey";
import ModelsSection from "../setup/ModelsSection";
import PresetsSection from "../setup/PresetsSection";
import MemorySection from "./MemorySection";

function HardwarePane({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const openModels = () => {
    useModels.getState().close();
    useModels.getState().setTab(RECOMMENDED);
    useStore.getState().setSection("models");
    onClose();
  };
  return <>
    <PresetsSection />
    <div className="flex flex-wrap items-center justify-between gap-2 max-w-2xl mb-4">
      <span className="text-xs text-[var(--color-muted)]">{t("prefs.hardware.catalog")}</span>
      <button type="button" className="cr-chip" onClick={openModels}>
        {t("queue.openModels")} <ArrowRight size={14} aria-hidden="true" />
      </button>
    </div>
    <ModelsSection />
    <MemorySection />
    <MachineCheck />
  </>;
}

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
      panes={{ models: <HardwarePane onClose={onClose} />, cloud: <div data-settings-part="key" className="max-w-2xl"><OpenRouterKey onAssistant={() => { onClose(); openOpenRouterAssistant(); }} /><CloudRouting /><CloudEstimates /></div>, network: <><NetworkMode /><ProxySection /></>, agent: <AgentPanel /> }} />
  );
}
