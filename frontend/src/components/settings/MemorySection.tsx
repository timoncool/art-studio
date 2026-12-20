import { useCallback, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Gauge, Layers, Loader2, MemoryStick, Pin, RotateCcw, Ruler, Scale, Shrink, Timer, TriangleAlert } from "lucide-react";
import { api, postCoded } from "../../lib/api";
import { art, type MemoryStatus, type ModelCard } from "../../lib/art";
import { useCommands } from "../../lib/commands";
import Hint from "../Hint";
import { failureOf, type Failure } from "../shell/memoryPinLogic";
import { MODES, gigabytes, idleChoices, limitChoices, reserveSteps } from "./memoryLogic";
import SettingSwitch from "./SettingSwitch";

/** What a refused request of the section was, so that a click asks it again. */
type Retry = { kind: "read" } | { kind: "models" } | { kind: "calibrate" } | { kind: "change"; key: string; value: string };
type Refused = Failure & { retry: Retry };
const refusedBy = (problem: unknown, retry: Retry): Refused => ({ ...failureOf(problem), retry });
const SELECT = "shrink-0 bg-[var(--color-surface)] border border-[var(--color-border)] rounded-md px-2 py-1 text-[12px] focus:border-[var(--color-accent)] focus:outline-none";

/** Follows the memory of the computer while the section is shown, and changes its rules. */
function useMemory() {
  const [memory, setMemory] = useState<MemoryStatus | null>(null);
  const [error, setError] = useState<Refused | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const load = useCallback((): Promise<void> => art.memory().then((answer) => { setMemory(answer); setError(null); }, (problem: unknown) => setError(refusedBy(problem, { kind: "read" }))), []);
  useEffect(() => {
    art.memory().then((answer) => { setMemory(answer); setError(null); }, (problem: unknown) => setError(refusedBy(problem, { kind: "read" })));
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [load]);
  const change = useCallback(async (key: string, value: string) => {
    setSaving(key);
    try { await api.setSelection(key, value); await load(); } catch (problem) { setError(refusedBy(problem, { kind: "change", key, value })); } finally { setSaving(null); }
  }, [load]);
  return { memory, error, saving, change, load, setMemory, setError };
}

/** What failed, what to do, a button to ask again, and the code in brackets. */
function RefusalLine({ error, again }: { error: Refused; again: () => void }) {
  const { t } = useTranslation();
  const said = error.retry.kind === "calibrate" ? t("memory.calibrateFailed", { reason: error.reason }) : t("prefs.memory.failed", { reason: error.reason });
  return (
    <p role="alert" className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--color-bad)]">
      <span>{said} ({error.code})</span>
      <button type="button" onClick={again} className="px-2 py-0.5 rounded border border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-surface-2)]">{t("memory.retry")}</button>
    </p>
  );
}

const usable = (all: ModelCard[]) => all.filter((card) => !card.unavailable && card.place === "local");

/** The memory rules: how far a model may leave the card, the reserve, the limit, the idle unload, the pin, and the calibration of plans. */
export default function MemorySection() {
  const { t } = useTranslation();
  const { memory, error, saving, change, load, setMemory, setError } = useMemory();
  const [models, setModels] = useState<ModelCard[]>([]);
  const [model, setModel] = useState("");
  const [calibrating, setCalibrating] = useState(false);
  const [unmeasuredModel, setUnmeasuredModel] = useState<string | null>(null);
  const [reserve, setReserve] = useState<number | null>(null);
  const ids = { mode: useId(), reserve: useId(), limit: useId(), idle: useId(), weights: useId(), model: useId() };

  useEffect(() => {
    art.models().then((all) => setModels(usable(all)), (problem: unknown) => setError(refusedBy(problem, { kind: "models" })));
  }, [setError]);

  const rules = memory?.rules;
  const chosen = model || models[0]?.id || "";
  const calibrate = async () => {
    if (!chosen || calibrating) return;
    setCalibrating(true);
    try {
      const answer = await postCoded<{ memory: MemoryStatus; calibrated: { applied: boolean } }>("/memory/calibrate", { model: chosen });
      setMemory(answer.memory);
      setUnmeasuredModel(answer.calibrated.applied ? null : chosen);
      setError(null);
    } catch (problem) {
      setError(refusedBy(problem, { kind: "calibrate" }));
    } finally {
      setCalibrating(false);
    }
  };
  const again = (retry: Retry) => {
    if (retry.kind === "read") void load();
    else if (retry.kind === "models") art.models().then((all) => { setModels(usable(all)); setError(null); }, (problem: unknown) => setError(refusedBy(problem, retry)));
    else if (retry.kind === "calibrate") void calibrate();
    else void change(retry.key, retry.value);
  };

  useCommands("memory-settings", rules ? [
    { id: "memory-calibrate", label: t("prefs.memory.calibrate"), group: t("prefs.memory.title"), disabled: !chosen || calibrating, run: () => void calibrate() },
  ] : []);

  if (!memory || !rules) {
    return (
      <section data-settings-part="memory" className="max-w-2xl mt-4 text-[12px] text-[var(--color-muted)]">
        <h4 className="mb-2 text-[13px] font-semibold text-[var(--color-text)]">{t("prefs.memory.title")}</h4>
        {error ? <RefusalLine error={error} again={() => again(error.retry)} /> : <Loader2 size={14} className="animate-spin" aria-label={t("prefs.memory.loading")} />}
      </section>
    );
  }

  const card = memory.cards[0];
  const shownReserve = reserve ?? rules.reserve_bytes / 1024 ** 2;
  const [reserveMin, reserveMax] = memory.limits.vram_reserve_mb;
  const idle = rules.idle ?? 0;
  const limit = rules.limit_bytes == null ? 0 : Math.round(rules.limit_bytes / 1024 ** 2);
  const stale = memory.measures.some((measure) => measure.stale);
  const last = memory.last_run;
  const row = "flex items-center gap-3 px-3 py-2.5";
  const title = "text-[13px] font-medium";
  const hint = "block text-[11px] leading-snug text-[var(--color-muted)]";
  const hints = {
    mode: t(`prefs.memory.modeHint.${rules.mode}`),
    reserve: t("prefs.memory.reserveHint"),
    limit: t("prefs.memory.limitHint"),
    idle: t("prefs.memory.idleHint"),
    pin: t("prefs.memory.pinHint"),
    weights: t(`prefs.memory.weightsHint.${rules.weights}`),
    model: t("prefs.memory.calibrationHint"),
  };

  return (
    <section data-settings-part="memory" className="max-w-2xl mt-4 space-y-2">
      <h4 className="text-[13px] font-semibold">{t("prefs.memory.title")}</h4>
      <p className="text-[12px] text-[var(--color-muted)] mono">
        {card && memory.budget.card_bytes != null
          ? t("prefs.memory.now", { budget: gigabytes(memory.budget.card_bytes), free: gigabytes(card.counted_free_bytes), total: gigabytes(card.counted_total_bytes) })
          : t("prefs.memory.nowNoCard", { free: gigabytes(memory.ram.free_bytes) })}
        {card?.shared ? ` · ${t("prefs.memory.shared")}` : ""}
      </p>
      <div className="rounded-lg border border-[var(--color-border)] divide-y divide-[var(--color-border)] bg-[var(--color-surface-2)]/40">
        <div className={row}>
          <Layers size={15} className="shrink-0 text-[var(--color-accent-2)]" />
          <div className="min-w-0 flex-1">
            <label htmlFor={ids.mode} className={title}>{t("prefs.memory.mode")}</label>
            <Hint label={t("prefs.memory.mode")} text={hints.mode} />
            <span id={`${ids.mode}-hint`} className={hint}>{hints.mode}</span>
          </div>
          <select id={ids.mode} aria-describedby={`${ids.mode}-hint`} className={SELECT} value={rules.mode} disabled={saving === "memory_mode"} onChange={(event) => void change("memory_mode", event.target.value)}>
            {MODES.map((mode) => <option key={mode} value={mode}>{t(`prefs.memory.modes.${mode}`)}</option>)}
          </select>
        </div>
        <div className={row}>
          <Gauge size={15} className="shrink-0 text-[var(--color-accent-2)]" />
          <div className="min-w-0 flex-1">
            <label htmlFor={ids.reserve} className={title}>{t("prefs.memory.reserve")}</label>
            <Hint label={t("prefs.memory.reserve")} text={hints.reserve} />
            <span id={`${ids.reserve}-hint`} className={hint}>{hints.reserve}</span>
          </div>
          <input id={ids.reserve} aria-describedby={`${ids.reserve}-hint`} type="range" className="shrink-0 w-32 accent-[var(--color-accent)]" {...reserveSteps(reserveMin, reserveMax)} value={shownReserve}
            onChange={(event) => setReserve(Number(event.target.value))}
            onPointerUp={() => { if (reserve != null) void change("vram_reserve_mb", String(reserve)).then(() => setReserve(null)); }}
            onKeyUp={() => { if (reserve != null) void change("vram_reserve_mb", String(reserve)).then(() => setReserve(null)); }} />
          <span className="w-14 text-right mono text-[11px] tabular-nums text-[var(--color-muted)]">{(shownReserve / 1024).toFixed(1)} {t("units.gb")}</span>
        </div>
        <div className={row}>
          <Ruler size={15} className="shrink-0 text-[var(--color-accent-2)]" />
          <div className="min-w-0 flex-1">
            <label htmlFor={ids.limit} className={title}>{t("prefs.memory.limit")}</label>
            <Hint label={t("prefs.memory.limit")} text={hints.limit} />
            <span id={`${ids.limit}-hint`} className={hint}>{hints.limit}</span>
          </div>
          <select id={ids.limit} aria-describedby={`${ids.limit}-hint`} className={SELECT} value={limit} disabled={saving === "vram_limit_mb"} onChange={(event) => void change("vram_limit_mb", event.target.value)}>
            {limitChoices(limit).map((megabytes) => (
              <option key={megabytes} value={megabytes}>{megabytes === 0 ? t("prefs.memory.limitOff") : `${(megabytes / 1024).toFixed(megabytes % 1024 === 0 ? 0 : 1)} ${t("units.gb")}`}</option>
            ))}
          </select>
        </div>
        <div className={row}>
          <Timer size={15} className="shrink-0 text-[var(--color-accent-2)]" />
          <div className="min-w-0 flex-1">
            <label htmlFor={ids.idle} className={title}>{t("prefs.memory.idle")}</label>
            <Hint label={t("prefs.memory.idle")} text={hints.idle} />
            <span id={`${ids.idle}-hint`} className={hint}>{hints.idle}</span>
          </div>
          <select id={ids.idle} aria-describedby={`${ids.idle}-hint`} className={SELECT} value={rules.idle === 0 ? "queue" : idle} disabled={saving === "idle_unload_seconds" || rules.pin} onChange={(event) => void change("idle_unload_seconds", event.target.value)}>
            <option value="queue">{t("prefs.memory.idleQueue")}</option>
            {idleChoices(idle).map((seconds) => (
              <option key={seconds} value={seconds}>{seconds === 0 ? t("prefs.memory.idleNever") : t("prefs.memory.minutes", { count: Math.round(seconds / 60) })}</option>
            ))}
          </select>
        </div>
        <SettingSwitch icon={Pin} label={t("prefs.memory.pin")} hint={hints.pin} tip={hints.pin} on={rules.pin} busy={saving === "pin_model"}
          onToggle={() => void change("pin_model", rules.pin ? "off" : "on")} />
        <div className={row}>
          <Scale size={15} className="shrink-0 text-[var(--color-accent-2)]" />
          <div className="min-w-0 flex-1">
            <label htmlFor={ids.weights} className={title}>{t("prefs.memory.weights")}</label>
            <Hint label={t("prefs.memory.weights")} text={hints.weights} />
            <span id={`${ids.weights}-hint`} className={hint}>{hints.weights}</span>
          </div>
          <select id={ids.weights} aria-describedby={`${ids.weights}-hint`} className={SELECT} value={rules.weights} disabled={saving === "weights"} onChange={(event) => void change("weights", event.target.value)}>
            <option value="quant">{t("prefs.memory.weightsQuant")}</option>
            <option value="full">{t("prefs.memory.weightsFull")}</option>
          </select>
        </div>
        <div className={row}>
          <MemoryStick size={15} className="shrink-0 text-[var(--color-accent-2)]" />
          <div className="min-w-0 flex-1">
            <label htmlFor={ids.model} className={title}>{t("prefs.memory.calibration")}</label>
            <Hint label={t("prefs.memory.calibration")} text={hints.model} />
            <span id={`${ids.model}-hint`} className={hint}>{hints.model}</span>
            <span id={`${ids.model}-measured`} className={hint}>{t("prefs.memory.measured", { count: memory.measures.filter((measure) => measure.calibrated).length })}</span>
            <span role="status" className="block text-[11px] text-[var(--color-warn)] first-letter:uppercase">
              {unmeasuredModel === chosen && t("runs.noPeak")}
            </span>
          </div>
          <select id={ids.model} aria-describedby={`${ids.model}-hint ${ids.model}-measured`} className={`${SELECT} max-w-[10rem]`} value={chosen} disabled={calibrating || models.length === 0} onChange={(event) => setModel(event.target.value)}>
            {models.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}
          </select>
          <button type="button" onClick={() => void calibrate()} disabled={!chosen || calibrating || memory.status.busy}
            className="shrink-0 inline-flex items-center gap-1.5 rounded-md border border-[var(--color-border)] px-2.5 py-1 text-[12px] hover:border-[var(--color-accent)] disabled:opacity-60">
            {calibrating && <Loader2 size={12} className="animate-spin" />}
            {calibrating ? t("prefs.memory.calibrating") : t("prefs.memory.calibrate")}
          </button>
        </div>
        {memory.quants.map((chosen) => (
          <div key={chosen.family} className={row} data-quant={chosen.family}>
            <Shrink size={15} className="shrink-0 text-[var(--color-accent-2)]" />
            <span className="min-w-0 flex-1">
              <span className={`block ${title}`}>{t("prefs.memory.quants")}</span>
              <span className={`${hint} mono`}>{chosen.name} · {chosen.quant}</span>
              <span className={hint}>{chosen.in_use ? t("prefs.memory.quantsHint") : t("prefs.memory.quantWaiting")}</span>
            </span>
            <button type="button" onClick={() => void change(`quant.${chosen.family}`, "auto")} disabled={saving === `quant.${chosen.family}`}
              className="shrink-0 inline-flex items-center gap-1.5 rounded-md border border-[var(--color-border)] px-2.5 py-1 text-[12px] hover:border-[var(--color-accent)] disabled:opacity-60">
              <RotateCcw size={12} />{t("prefs.memory.quantAuto")}
            </button>
          </div>
        ))}
      </div>
      {stale && (
        <p className="flex items-start gap-1.5 text-[12px] text-[var(--color-warn)]"><TriangleAlert size={13} className="mt-0.5 shrink-0" />{t("prefs.memory.stale")}</p>
      )}
      {last && (last.peak_within === false || last.time_within === false) && (
        <p className="flex items-start gap-1.5 text-[12px] text-[var(--color-warn)]"><TriangleAlert size={13} className="mt-0.5 shrink-0" />
          {last.peak_within === false
            ? t("prefs.memory.peakOver", { peak: gigabytes(last.peak_vram_bytes ?? 0), plan: gigabytes(last.planned_vram_bytes) })
            : t("prefs.memory.timeOff", { took: Math.round(last.seconds), plan: Math.round(last.planned_seconds ?? 0) })}
        </p>
      )}
      {last?.symptom && <p className="text-[12px] text-[var(--color-warn)]">{last.symptom.text}</p>}
      {error && <RefusalLine error={error} again={() => again(error.retry)} />}
    </section>
  );
}
