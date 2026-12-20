import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Bug, ExternalLink, Loader2, X } from "lucide-react";
import { useEscapeLayer } from "../../lib/escape";
import { useModalTab } from "../../lib/modalTab";
import { issueReportUrl, type IssueKind, type ReportGpu } from "../../lib/links";

const fields = {
  bug: ["what", "steps", "expected"],
  idea: ["problem", "proposal", "examples"],
  question: ["ask"],
} as const;

const button = "inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--color-border)] hover:border-[var(--color-accent)]";
type Draft = { what: string; steps: string; expected: string; attach_log: boolean };
const empty = { what: "", steps: "", expected: "", attach_log: false };

export function ProblemReportButton({ label, className, gpu }: { label: string; className: string; gpu?: ReportGpu | null }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" aria-haspopup="dialog" className={className} onClick={() => setOpen(true)}>
      <Bug size={13} aria-hidden="true" />{label}
    </button>
    {open && <ReportDialog label={label} gpu={gpu} close={() => setOpen(false)} />}
  </>;
}

function ReportDialog({ label, gpu, close }: { label: string; gpu?: ReportGpu | null; close: () => void }) {
  const { t, i18n } = useTranslation();
  const title = useId();
  const ref = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  const [kind, choose] = useState<IssueKind>("bug");
  const [drafts, change] = useState({ bug: { ...empty, attach_log: true }, idea: empty, question: empty });
  const [expanded, expand] = useState(false);
  const [preview, show] = useState<{ body: string; text: string }>();
  const [problem, fail] = useState("");
  const [busy, wait] = useState(false);
  const [sent, done] = useState<number>();
  const draft = drafts[kind];
  const update = (patch: Partial<Draft>) => {
    fail("");
    change({ ...drafts, [kind]: { ...draft, ...patch } });
  };
  const language = (i18n.resolvedLanguage ?? i18n.language).split("-")[0];
  const body = JSON.stringify({ kind, ...draft, ui_lang: language });
  const valid = Array.from(draft.what.trim()).length >= 10 && (kind !== "idea" || !!draft.steps.trim());
  const github = issueReportUrl(__APP_VERSION__, gpu, language, kind, draft);
  const dismiss = () => { if (!sending.current) close(); };
  useModalTab(ref);
  useEscapeLayer(dismiss, true, true, ref);
  useLayoutEffect(() => {
    const from = document.activeElement;
    ref.current?.querySelector("textarea")?.focus();
    return () => { if (from instanceof HTMLElement) from.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    if (!expanded || !valid || sent) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const r = await fetch("/v1/problem/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: controller.signal });
        if (!r.ok) throw new Error();
        const text = JSON.stringify(await r.json(), null, 2);
        if (!controller.signal.aborted) show({ body, text });
      } catch {
        if (!controller.signal.aborted) show({ body, text: t("issueForm.error") });
      }
    }, 220);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [expanded, valid, sent, body, t]);

  async function send() {
    if (sending.current || !valid || sent) return;
    sending.current = true;
    wait(true);
    fail("");
    try {
      const r = await fetch("/v1/problem/report", { method: "POST", headers: { "Content-Type": "application/json" }, body });
      const reply = await r.json();
      if (r.ok && Number.isSafeInteger(reply.number) && reply.number > 0) done(reply.number);
      else if (reply.code === "rate") fail(t("issueForm.rate", { min: Math.max(1, Math.ceil((reply.retry_after_s || 60) / 60)) }));
      else fail(t(reply.code === "offline" ? "issueForm.offline" : "issueForm.error"));
    } catch {
      fail(t("issueForm.error"));
    } finally {
      sending.current = false;
      wait(false);
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[100] grid place-items-center glass-scrim p-3" onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) dismiss(); }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={title} data-problem-report=""
        className="w-full max-w-[530px] max-h-[90vh] overflow-auto rounded-2xl border border-[var(--color-border)] bg-[var(--color-overlay)] text-[var(--color-text)] p-5 text-[13px] shadow-xl space-y-4">
        <div className="flex items-center justify-between">
          <h3 id={title} className="font-semibold text-[16px]">{label}</h3>
          <button type="button" className="p-1" onClick={dismiss} disabled={busy} aria-label={t("issueForm.close")}><X size={16} /></button>
        </div>
        {sent ? <div role="status">{t("issueForm.sent")} · <a className="underline" target="_blank" rel="noreferrer"
          href={"https://github.com/timoncool/art-studio/issues/" + sent}>#{sent}</a></div> : <>
          <fieldset disabled={busy} className="space-y-3 min-w-0">
            <div className="flex gap-1 rounded-lg bg-[var(--color-surface)] p-1">
              {(["bug","idea","question"] as const).map(k => <button key={k} type="button" aria-pressed={k === kind}
                onClick={() => { choose(k); fail(""); }} className="flex-1 rounded-md p-2 aria-pressed:bg-[var(--color-surface-2)] aria-pressed:text-[var(--color-accent)]">
                {t(`issueForm.${k}` as const)}
              </button>)}
            </div>
            {fields[kind].map((key, i) => {
              const field = (["what", "steps", "expected"] as const)[i];
              return <label key={key} className="block">{t(`issueForm.${key}` as const)}
                <textarea name={field} required={i === 0 || key === "proposal"} value={draft[field]}
                  rows={i === 0 ? 3 : 2} maxLength={i === 2 ? 2000 : 4000} placeholder={i === 0 ? t("issueForm.min") : undefined}
                  className="block mt-1 w-full resize-y rounded-lg border border-[var(--color-border)] p-2 bg-[var(--color-surface)] focus:border-[var(--color-accent)]"
                  onChange={e => update({ [field]: e.target.value })} />
              </label>;
            })}
            <label className="flex items-center gap-2"><input type="checkbox" checked={draft.attach_log}
              onChange={e => update({ attach_log: e.target.checked })} />{t("issueForm.attach")}</label>
            <p className="text-[12px] text-[var(--color-muted)]">{t("issueForm.public")}</p>
            <button type="button" className="underline disabled:opacity-50" aria-expanded={expanded} disabled={!valid}
              onClick={() => expand(!expanded)}>{t("issueForm.preview")}</button>
            {expanded && valid && <pre className="max-h-44 overflow-auto text-[11px] whitespace-pre-wrap break-all">{preview?.body === body ? preview.text : "…"}</pre>}
          </fieldset>
          {problem && <p role="alert" className="text-[var(--color-warn)]">{problem}</p>}
          {github.overflow && <p role="status">{t("issueForm.long")}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <a className={button} href={github.url} target="_blank" rel="noreferrer">{t("issueForm.github")}<ExternalLink size={13} /></a>
            <button type="button" disabled={!valid || busy} onClick={() => void send()}
              className="flex items-center gap-2 rounded-lg bg-[var(--color-accent)] px-4 py-2 text-white font-semibold disabled:opacity-45">
              {busy && <Loader2 size={14} className="animate-spin" />}{t("issueForm.send")}
            </button>
          </div>
        </>}
      </div>
    </div>, document.body);
}
