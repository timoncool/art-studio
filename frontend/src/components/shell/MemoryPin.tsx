import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Pin, PinOff } from "lucide-react";
import { api, SELECTION_CHANGED } from "../../lib/api";
import { art, type MemoryStatus } from "../../lib/art";
import { useCommands } from "../../lib/commands";
import { useCreate } from "../create/createStore";
import { MODES } from "../settings/memoryLogic";
import { failureOf, loadedLine, quantCommands, type Failure } from "./memoryPinLogic";

/** The model in memory, in the header: its name, what it holds on the card and when it leaves; the pin keeps it loaded. */
type Said = { kind: "mode"; mode: (typeof MODES)[number] } | { kind: "quant"; model: string; quant: string } | { kind: "pin" } | { kind: "calibrate" };
type Refused = Failure & { said: Said; again: () => void };

export default function MemoryPin() {
  const { t } = useTranslation();
  const [memory, setMemory] = useState<MemoryStatus | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<Refused | null>(null);
  const [unread, setUnread] = useState<Failure | null>(null);
  const [calibrating, setCalibrating] = useState(false);
  const load = useCallback(() => {
    art.memory().then((answer) => { setMemory(answer); setUnread(null); }, (problem: unknown) => setUnread(failureOf(problem)));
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
  const change = (key: string, value: string, said: Said) => {
    const again = () => change(key, value, said);
    api.setSelection(key, value).then(() => { setFailed(null); load(); }, (problem: unknown) => setFailed({ ...failureOf(problem), said, again }));
  };
  const calibrate = (model: string) => {
    if (calibrating) return;
    setCalibrating(true);
    art.calibrate(model).then((answer) => { setMemory(answer); setFailed(null); }, (problem: unknown) => setFailed({ ...failureOf(problem), said: { kind: "calibrate" }, again: () => calibrate(model) })).finally(() => setCalibrating(false));
  };
  const loadedName = loaded ? names[loaded.set] ?? loaded.set : null;
  const formModel = useCreate((s) => s.models.find((model) => model.id === s.modelId));
  const target = loaded && loadedName ? { id: loaded.set, name: loadedName } : formModel && formModel.place === "local" && !formModel.unavailable ? { id: formModel.id, name: formModel.name } : null;
  useCommands("memory", memory ? [
    ...MODES.map((mode) => ({ id: `memory-mode-${mode}`, label: `${t("prefs.memory.mode")}: ${t(`prefs.memory.modes.${mode}`)}`, group: t("prefs.memory.title"), run: () => change("memory_mode", mode, { kind: "mode", mode }) })),
    { id: "memory-pin", label: memory.rules.pin ? t("prefs.memory.unpin") : t("prefs.memory.pinNow"), group: t("prefs.memory.title"), run: () => change("pin_model", memory.rules.pin ? "off" : "on", { kind: "pin" }) },
    ...quantCommands(memory.quants).map((command) => ({ id: command.id, label: t("memory.quantAuto", { model: command.model, quant: command.quant }), group: t("prefs.memory.title"), run: () => change(command.setting.key, command.setting.value, { kind: "quant", model: command.model, quant: command.quant }) })),
    ...(target ? [{ id: "memory-calibrate-loaded", label: t("memory.calibrateLoaded", { model: target.name }), group: t("prefs.memory.title"), disabled: calibrating, run: () => calibrate(target.id) }] : []),
  ] : []);
  if (unread) {
    const said = `${t("memory.readFailed", { reason: unread.reason })} (${unread.code})`;
    return (
      <span role="alert" className="inline-flex shrink-0 items-center gap-1 h-8 mono text-[11px] text-[var(--color-bad)]" title={said}>
        <AlertTriangle size={14} aria-hidden="true" />
        <span className="sr-only xl:not-sr-only xl:max-w-[16rem] xl:truncate">{said}</span>
        <button type="button" onClick={load} className="px-1.5 py-0.5 rounded border border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-surface-2)]">{t("memory.retry")}</button>
      </span>
    );
  }
  const wordsOf = ({ said, reason }: Refused): string => {
    switch (said.kind) {
      case "mode": return t("memory.modeFailed", { reason, mode: t(`prefs.memory.modes.${said.mode}`) });
      case "quant": return t("memory.quantFailed", { reason, model: said.model, quant: said.quant });
      case "pin": return t("memory.pinFailed", { reason });
      case "calibrate": return t("memory.calibrateFailed", { reason });
    }
  };
  const told = failed ? `${wordsOf(failed)} (${failed.code})` : null;
  const alert = failed && told && (
    <span role="alert" className="inline-flex items-center gap-1 text-[var(--color-bad)]" title={told}>
      <AlertTriangle size={13} aria-hidden="true" />
      <span className="sr-only xl:not-sr-only xl:max-w-[16rem] xl:truncate">{told}</span>
      <button type="button" onClick={failed.again} className="px-1.5 py-0.5 rounded border border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-surface-2)]">{t("memory.retry")}</button>
    </span>
  );
  if (!memory || !loaded || !loadedName) return alert ? <span className="inline-flex shrink-0 items-center h-8 mono text-[11px]">{alert}</span> : null;
  const pinned = memory.rules.pin;
  const line = loadedLine(loaded);
  const leaves = line.minutes == null ? null : t("memory.leavesIn", { count: line.minutes });
  const label = pinned ? t("memory.unpin") : t("memory.pin");
  const toggle = () => change("pin_model", pinned ? "off" : "on", { kind: "pin" });
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 h-8 pl-1 xl:pl-2.5 pr-1 rounded-md bg-[var(--color-surface-2)] border border-[var(--color-border)] mono text-[11px]"
      title={[t("memory.loaded", { model: loadedName }), pinned ? t("memory.pinned") : leaves].filter(Boolean).join(" · ")}>
      <span className="hidden xl:inline max-w-[9rem] truncate">{loadedName}</span>
      {line.gigabytes != null && <span className="hidden sm:inline tabular-nums text-[var(--color-muted)]">{line.gigabytes} {t("units.gb")}</span>}
      <button type="button" onClick={toggle} aria-pressed={pinned} aria-label={label} title={label}
        className={`grid h-6 w-6 place-items-center rounded transition-colors ${pinned ? "text-[var(--color-accent)]" : "text-[var(--color-muted)] hover:text-[var(--color-text)]"}`}>
        {pinned ? <Pin size={13} /> : <PinOff size={13} />}
      </button>
      {alert}
    </span>
  );
}
