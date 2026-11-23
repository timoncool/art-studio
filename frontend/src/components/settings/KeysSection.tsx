import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { OctagonAlert, Plus, RotateCcw, Search, TriangleAlert, X } from "lucide-react";
import { ACTIONS, AREAS, conflictsOf, keysIn, plainEverywhere, showKey, typedInField, type ActionDef } from "../../lib/keymap";
import { resetAllKeys, resetKeys, retryKeys, setKeys, setRecording, useKeymap } from "../../lib/keyStore";
import { comboOf } from "../../lib/shortcuts";
import { useEscapeLayer } from "../../lib/escape";
import { actionName } from "../../lib/keyNames";
import ConfirmDialog from "../ConfirmDialog";

const MAX_KEYS = 4;

type Note = { id: string; text: string; tone: "bad" | "warn" };

/** Settings, Keys: every action with its keys, found by name or by key; a key is set by pressing it, and one already taken is refused or marked. */
export default function KeysSection() {
  const { t } = useTranslation();
  const { overrides, problem } = useKeymap();
  const [query, setQuery] = useState("");
  const [recording, setRecordingId] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);

  const nameOf = (def: ActionDef) => actionName(t, def.id);
  const stop = () => setRecordingId(null);
  useEscapeLayer(stop, recording !== null);

  useEffect(() => {
    if (recording === null) return;
    setRecording(true);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") return;
      const combo = comboOf(event);
      if (combo === null) return;
      event.preventDefault();
      event.stopPropagation();
      const own = ACTIONS.find((def) => def.id === recording);
      if (!own) return;
      const mine = keysIn(own, overrides);
      if (mine.includes(combo)) { setNote({ id: recording, text: t("keys.already", { key: showKey(combo) }), tone: "warn" }); return; }
      if (mine.length >= MAX_KEYS) { setNote({ id: recording, text: t("keys.tooMany", { count: MAX_KEYS }), tone: "warn" }); return; }
      if (typedInField(own, combo)) { setNote({ id: recording, text: t("keys.typedInField", { key: showKey(combo) }), tone: "bad" }); return; }
      if (plainEverywhere(own, combo)) { setNote({ id: recording, text: t("keys.plainEverywhere", { key: showKey(combo) }), tone: "bad" }); return; }
      const { red } = conflictsOf(recording, combo, overrides);
      if (red.length > 0) {
        setNote({ id: recording, text: t("keys.refused", { key: showKey(combo), list: red.map((def) => `${nameOf(def)} (${t(`keys.area.${def.area}`)})`).join(", ") }), tone: "bad" });
        return;
      }
      setKeys(recording, [...mine, combo]);
      setNote(null);
      setRecordingId(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      setRecording(false);
    };
  }, [recording, overrides, t]);   // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return AREAS.map((area) => ({
      area,
      rows: ACTIONS.filter((def) => def.area === area).filter((def) => {
        const text = `${actionName(t, def.id)} ${keysIn(def, overrides).map(showKey).join(" ")}`.toLowerCase();
        return words.every((word) => text.includes(word));
      }),
    })).filter((group) => group.rows.length > 0);
  }, [overrides, query, t]);

  const listOf = (defs: readonly ActionDef[]) => defs.map((other) => `${nameOf(other)} (${t(`keys.area.${other.area}`)})`).join(", ");

  const resetOne = (def: ActionDef) => {
    for (const combo of def.keys) {
      const { red } = conflictsOf(def.id, combo, overrides);
      if (red.length > 0) {
        setNote({ id: def.id, text: t("keys.resetRefused", { key: showKey(combo), list: listOf(red) }), tone: "bad" });
        return;
      }
    }
    setNote(null);
    resetKeys(def.id);
  };

  const remove = (def: ActionDef, combo: string) => {
    setNote(null);
    setKeys(def.id, keysIn(def, overrides).filter((key) => key !== combo));
  };

  return (
    <div className="space-y-3 max-w-2xl">
      {problem && (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-[var(--color-warn)] px-3 py-2 text-[12px]">
          <TriangleAlert size={14} className="mt-0.5 shrink-0 text-[var(--color-warn)]" />
          <span className="flex-1">{t(`keys.problem.${problem}`)}</span>
          <button type="button" onClick={problem === "unreadable" ? resetAllKeys : retryKeys} className="shrink-0 underline hover:no-underline">
            {problem === "unreadable" ? t("keys.resetAll") : t("keys.retry")}
          </button>
        </p>
      )}
      <div className="flex items-center gap-2">
        <div className="flex flex-1 items-center gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5">
          <Search size={14} className="text-[var(--color-muted)]" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("keys.search")} aria-label={t("keys.search")} className="flex-1 bg-transparent text-[13px] focus:outline-none" />
        </div>
        <button type="button" onClick={() => setConfirmAll(true)} disabled={Object.keys(overrides).length === 0}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--color-border)] px-3 py-1.5 text-[12px] disabled:opacity-40 hover:bg-[var(--color-surface-2)]">
          <RotateCcw size={13} />{t("keys.resetAll")}
        </button>
      </div>
      <p className="text-[11px] text-[var(--color-muted)]">{t("keys.legend")}</p>
      {groups.length === 0 && (
        <p className="text-[13px] text-[var(--color-muted)]">
          {t("keys.none", { query })}{" "}
          <button type="button" onClick={() => setQuery("")} className="underline hover:no-underline">{t("keys.resetFilter")}</button>
        </p>
      )}
      {groups.map(({ area, rows }) => (
        <section key={area} aria-label={t(`keys.area.${area}`)} className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)]/40">
          <h4 className="px-3 pt-2 pb-1 text-[11px] uppercase tracking-wide text-[var(--color-muted)]">{t(`keys.area.${area}`)}</h4>
          <ul className="divide-y divide-[var(--color-border)]">
            {rows.map((def) => {
              const keys = keysIn(def, overrides);
              const changed = def.id in overrides;
              const shown = note?.id === def.id ? note : null;
              return (
                <li key={def.id} data-action={def.id} className="px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 text-[13px]">
                      {nameOf(def)}
                      {!def.live && <span className="ml-2 text-[10px] text-[var(--color-muted)]">{t("keys.later")}</span>}
                    </span>
                    {keys.length === 0 && <span className="text-[11px] text-[var(--color-muted)]">{t("keys.noKey")}</span>}
                    {keys.map((combo) => {
                      const { red, yellow } = conflictsOf(def.id, combo, overrides);
                      const bad = red.length > 0;
                      const warn = !bad && yellow.length > 0;
                      const why = bad ? t("keys.conflictWith", { key: showKey(combo), list: listOf(red) }) : warn ? t("keys.sharedWith", { list: listOf(yellow) }) : undefined;
                      return (
                        <span key={combo} title={why} data-conflict={bad ? "red" : warn ? "yellow" : undefined} className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${bad ? "border-[var(--color-bad)]" : warn ? "border-[var(--color-warn)]" : "border-[var(--color-border)]"}`}>
                          {bad && <OctagonAlert size={11} className="text-[var(--color-bad)]" aria-label={why} />}
                          {warn && <TriangleAlert size={11} className="text-[var(--color-warn)]" aria-label={why} />}
                          <kbd className="mono text-[11px]">{showKey(combo)}</kbd>
                          <button type="button" onClick={() => remove(def, combo)} aria-label={t("keys.removeKey", { key: showKey(combo), name: nameOf(def) })} className="text-[var(--color-muted)] hover:text-[var(--color-text)]"><X size={11} /></button>
                        </span>
                      );
                    })}
                    {recording === def.id
                      ? <span role="status" className="rounded border border-[var(--color-accent)] px-2 py-0.5 text-[11px] text-[var(--color-accent)]">{t("keys.press")}</span>
                      : <button type="button" onClick={() => { setNote(null); setRecordingId(def.id); }} aria-label={t("keys.addKey", { name: nameOf(def) })} title={t("keys.addKey", { name: nameOf(def) })}
                          className="rounded border border-[var(--color-border)] p-1 text-[var(--color-muted)] hover:text-[var(--color-text)]"><Plus size={12} /></button>}
                    {changed && <button type="button" onClick={() => resetOne(def)} aria-label={t("keys.resetOne", { name: nameOf(def) })} title={t("keys.resetOne", { name: nameOf(def) })}
                      className="rounded border border-[var(--color-border)] p-1 text-[var(--color-muted)] hover:text-[var(--color-text)]"><RotateCcw size={12} /></button>}
                  </div>
                  {shown && (
                    <p role="alert" data-tone={shown.tone} className={`mt-1 flex items-start gap-1.5 text-[12px] ${shown.tone === "bad" ? "text-[var(--color-bad)]" : "text-[var(--color-warn)]"}`}>
                      {shown.tone === "bad" ? <OctagonAlert size={13} className="mt-0.5 shrink-0" /> : <TriangleAlert size={13} className="mt-0.5 shrink-0" />}
                      <span>{shown.text}</span>
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {confirmAll && (
        <ConfirmDialog title={t("keys.resetAll")} message={t("keys.resetAllAsk")} confirmLabel={t("keys.resetAll")} danger
          onConfirm={() => { resetAllKeys(); setNote(null); setConfirmAll(false); }} onCancel={() => setConfirmAll(false)} />
      )}
    </div>
  );
}
