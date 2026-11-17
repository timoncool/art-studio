import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pin, PinOff } from "lucide-react";
import { api, SELECTION_CHANGED } from "../../lib/api";
import { art, type MemoryStatus } from "../../lib/art";
import { useCommands } from "../../lib/commands";
import { MODES } from "../settings/memoryLogic";
import { loadedLine, quantCommands } from "./memoryPinLogic";

/** The model in memory, in the header: its name, what it holds on the card and when it leaves; the pin keeps it loaded. */
export default function MemoryPin() {
  const { t } = useTranslation();
  const [memory, setMemory] = useState<MemoryStatus | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const load = useCallback(() => {
    art.memory().then((answer) => { setMemory(answer); setUnread(null); }, (problem: unknown) => setUnread(problem instanceof Error ? problem.message : String(problem)));
  }, []);
  useEffect(() => {
    load();
    const timer = window.setInterval(load, 5000);
    window.addEventListener(SELECTION_CHANGED, load);
    return () => { window.clearInterval(timer); window.removeEventListener(SELECTION_CHANGED, load); };
  }, [load]);
  const loaded = memory?.status.loaded;
  const set = loaded?.set;
  useEffect(() => {
    if (!set) return;
    art.models().then((models) => setNames(Object.fromEntries(models.map((model) => [model.id, model.name]))), (problem: unknown) => console.warn("[memory] the model names were not read:", problem));
  }, [set]);
  const change = (key: string, value: string) => {
    api.setSelection(key, value).then(() => { setFailed(null); load(); }, (problem: unknown) => setFailed(problem instanceof Error ? problem.message : String(problem)));
  };
  useCommands("memory", memory ? [
    ...MODES.map((mode) => ({ id: `memory-mode-${mode}`, label: `${t("prefs.memory.mode")}: ${t(`prefs.memory.modes.${mode}`)}`, group: t("prefs.memory.title"), run: () => change("memory_mode", mode) })),
    { id: "memory-pin", label: memory.rules.pin ? t("prefs.memory.unpin") : t("prefs.memory.pinNow"), group: t("prefs.memory.title"), run: () => change("pin_model", memory.rules.pin ? "off" : "on") },
    ...quantCommands(memory.quants).map((command) => ({ id: command.id, label: t("memory.quantAuto", { model: command.model, quant: command.quant }), group: t("prefs.memory.title"), run: () => change(command.setting.key, command.setting.value) })),
  ] : []);
  if (unread) {
    const said = t("memory.readFailed", { reason: unread });
    return <span role="alert" className="hidden xl:inline-flex shrink-0 max-w-[16rem] truncate items-center h-8 mono text-[11px] text-[var(--color-bad)]" title={said}>{said}</span>;
  }
  if (!memory || !loaded) return null;
  const name = names[loaded.set] ?? loaded.set;
  const pinned = memory.rules.pin;
  const line = loadedLine(loaded);
  const leaves = line.minutes == null ? null : t("memory.leavesIn", { count: line.minutes });
  const label = pinned ? t("memory.unpin") : t("memory.pin");
  const toggle = () => change("pin_model", pinned ? "off" : "on");
  return (
    <span className="hidden xl:inline-flex shrink-0 items-center gap-1.5 h-8 pl-2.5 pr-1 rounded-md bg-[var(--color-surface-2)] border border-[var(--color-border)] mono text-[11px]"
      title={[t("memory.loaded", { model: name }), pinned ? t("memory.pinned") : leaves].filter(Boolean).join(" · ")}>
      <span className="max-w-[9rem] truncate">{name}</span>
      {line.gigabytes != null && <span className="tabular-nums text-[var(--color-muted)]">{line.gigabytes} {t("units.gb")}</span>}
      <button type="button" onClick={toggle} aria-pressed={pinned} aria-label={label} title={label}
        className={`p-1 rounded transition-colors ${pinned ? "text-[var(--color-accent)]" : "text-[var(--color-muted)] hover:text-[var(--color-text)]"}`}>
        {pinned ? <Pin size={13} /> : <PinOff size={13} />}
      </button>
      {failed && <span role="alert" className="max-w-[16rem] truncate text-[var(--color-bad)]" title={t("memory.pinFailed", { reason: failed })}>{t("memory.pinFailed", { reason: failed })}</span>}
    </span>
  );
}
