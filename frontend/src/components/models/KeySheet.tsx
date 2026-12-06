import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, KeyRound, Loader2, Trash2, X } from "lucide-react";
import { named } from "../../lib/a11y";
import type { SourceInfo } from "../../lib/catalog";
import { catalog } from "../../lib/catalogClient";
import { useEscapeLayer } from "../../lib/escape";
import { failureView } from "./modelsLogic";
import { useModels } from "./modelsStore";
import { StatusIcon } from "./StatusLine";

const REASONS = { download: "models.keys.for.download", gated: "models.keys.for.gated", private: "models.keys.for.private" } as const;
const reasonKey = (word: string) => (Object.hasOwn(REASONS, word) ? REASONS[word as keyof typeof REASONS] : "models.keys.for.other");

function useSourceKey(source: SourceInfo) {
  const { t } = useTranslation();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const fromEnvironment = source.key_source === "environment";
  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setNote(null);
    try {
      await action();
      setKey("");
      await useModels.getState().loadSources();
      setNote({ ok: true, text: done });
    } catch (problem) {
      setNote({ ok: false, text: failureView(problem).text ?? t("models.error.offline") });
    }
    setBusy(false);
  };
  const save = () => { void run(() => catalog.setKey(source.id, key.trim()), t("models.keys.saved")); };
  const remove = () => { void run(() => catalog.deleteKey(source.id), t("models.keys.removed")); };
  const reasons = [...new Set(source.needs_key_for.map(reasonKey))];
  return { key, setKey, busy, note, fromEnvironment, save, remove, reasons };
}

/** Inline API key bar inside a provider tab body: collapsed to one quiet line until expanded. */
export function SourceKeyBar({ source }: { source: SourceInfo }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { key, setKey, busy, note, fromEnvironment, save, remove, reasons } = useSourceKey(source);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open && !fromEnvironment) field.current?.focus();
  }, [open, fromEnvironment]);
  const summary = source.key_set
    ? t("models.keys.connected", { site: source.name })
    : t("models.keys.needed", { site: source.name });
  return (
    <section className={`md-keybar${source.key_set ? " set" : ""}`} aria-label={t("models.keys.title", { site: source.name })}>
      <div className="md-keybar-head">
        {source.key_set ? <Check size={14} className="good" aria-hidden="true" /> : <KeyRound size={14} aria-hidden="true" />}
        <span className="md-keybar-title">{summary}</span>
        {!open && reasons[0] && !source.key_set && <span className="md-quiet md-keybar-hint">{t(reasons[0], { site: source.name })}</span>}
        <span className="md-grow" />
        <button type="button" className="md-btn" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
          {t(source.key_set ? "models.keys.inlineEdit" : "models.keys.inlineAdd")}
          <ChevronDown size={14} className={open ? "rotate-180 transition-transform" : "transition-transform"} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <div className="md-keybar-body">
          {reasons.map((reason) => <p key={reason} className="md-key-why">{t(reason, { site: source.name })}</p>)}
          {fromEnvironment ? (
            <p className="md-key-why">{t("models.keys.fromEnv", { name: source.environment_variable })}</p>
          ) : (
            <form className="md-keybar-form" onSubmit={(event) => { event.preventDefault(); if (key.trim() && !busy) save(); }}>
              <input ref={field} type="password" data-mcp-secret className="md-input mono" value={key} autoComplete="off" spellCheck={false}
                placeholder={source.key_set ? t("models.keys.savedPlaceholder") : t("models.keys.placeholder")} aria-label={t("models.keys.field")}
                onChange={(event) => setKey(event.target.value)} />
              <button type="submit" className="md-btn main" disabled={busy || !key.trim()}>{busy && <Loader2 size={14} className="animate-spin" />}{t("models.keys.save")}</button>
              {source.key_set && <button type="button" className="md-btn" disabled={busy} onClick={remove}><Trash2 size={14} />{t("models.keys.delete")}</button>}
            </form>
          )}
          {note && <p role={note.ok ? "status" : "alert"} className="md-key-note md-status-text">{note.ok ? <Check size={14} aria-hidden="true" /> : <StatusIcon tone="bad" />}{note.text}</p>}
        </div>
      )}
    </section>
  );
}

/** The key of one site: what it is for, the field, check-and-save and removal. The service never gives the key back, so the field is always empty. */
export default function KeySheet({ source }: { source: SourceInfo }) {
  const { t } = useTranslation();
  const close = () => useModels.getState().setKeysOf(null);
  useEscapeLayer(close);
  const { key, setKey, busy, note, fromEnvironment, save, remove, reasons } = useSourceKey(source);
  const field = useRef<HTMLInputElement>(null);
  const titleId = useId();
  useEffect(() => { field.current?.focus(); }, []);
  return (
    <div className="md-key-scrim" onClick={close}>
      <form className="md-key" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => { event.preventDefault(); if (key.trim() && !busy && !fromEnvironment) save(); }}>
        <div className="md-key-head">
          <span id={titleId} className="md-kick">{t("models.keys.title", { site: source.name })}</span>
          <button type="button" className="md-icon" {...named(t("a11y.close"))} onClick={close}><X size={16} /></button>
        </div>
        {reasons.map((reason) => <p key={reason} className="md-key-why">{t(reason, { site: source.name })}</p>)}
        {fromEnvironment ? (
          <p className="md-key-why">{t("models.keys.fromEnv", { name: source.environment_variable })}</p>
        ) : (
          <>
            <input ref={field} type="password" data-mcp-secret className="md-input mono" value={key} autoComplete="off" spellCheck={false}
              placeholder={source.key_set ? t("models.keys.savedPlaceholder") : t("models.keys.placeholder")} aria-label={t("models.keys.field")}
              onChange={(event) => setKey(event.target.value)} />
            <div className="md-acts">
              <button type="submit" className="md-btn main" disabled={busy || !key.trim()}>{busy && <Loader2 size={14} className="animate-spin" />}{t("models.keys.save")}</button>
              {source.key_set && <button type="button" className="md-btn" disabled={busy} onClick={remove}><Trash2 size={14} />{t("models.keys.delete")}</button>}
            </div>
          </>
        )}
        {note && <p role={note.ok ? "status" : "alert"} className="md-key-note md-status-text">{note.ok ? <Check size={14} aria-hidden="true" /> : <StatusIcon tone="bad" />}{note.text}</p>}
      </form>
    </div>
  );
}
