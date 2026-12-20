import { useState } from "react";
import { ArrowRight, Boxes, Cpu } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useStore } from "../../store";
import { RECOMMENDED, useModels } from "../models/modelsStore";
import SettingsModal from "./SettingsModal";
import CloudRouting from "./CloudRouting";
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
  const [parts, setParts] = useState(false);
  const openModels = () => {
    useModels.getState().close();
    useModels.getState().setTab(RECOMMENDED);
    useStore.getState().setSection("models");
    onClose();
  };
  return <>
    <div className="flex max-w-2xl mb-4 rounded-lg p-1 gap-1 border border-[var(--color-border)] bg-[var(--color-surface)]">
      {[false, true].map(value => {
        const Icon = value ? Boxes : Cpu;
        return <button key={String(value)} type="button" onClick={() => setParts(value)} aria-pressed={parts === value}
          className={`flex min-w-0 flex-1 gap-2 items-center justify-center rounded-md px-2 py-1.5 text-[13px] font-medium ${parts === value ? "bg-[var(--color-surface-2)] text-[var(--color-accent)]" : "text-[var(--color-muted)] hover:text-[var(--color-text)]"}`}>
          <Icon size={14} aria-hidden="true" />{t(value ? "partsBrowser.title" : "partsBrowser.devices")}
        </button>;
      })}
    </div>
    {!parts && <PresetsSection />}
    {parts &&
    <div className="flex flex-wrap items-center justify-between gap-2 max-w-2xl mb-4">
      <span className="text-xs text-[var(--color-muted)]">{t("prefs.hardware.catalog")}</span>
      <button type="button" className="cr-chip" onClick={openModels}>
        {t("queue.openModels")} <ArrowRight size={14} aria-hidden="true" />
      </button>
    </div>}
    <ModelsSection parts={parts} />
    {!parts && <><MemorySection /><MachineCheck /></>}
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
      panes={{ models: <HardwarePane key={request} onClose={onClose} />, cloud: <div data-settings-part="key" className="max-w-2xl"><OpenRouterKey onAssistant={() => { onClose(); openOpenRouterAssistant(); }} /><CloudRouting /></div>, network: <><NetworkMode /><ProxySection /></>, agent: <AgentPanel /> }} />
  );
}
