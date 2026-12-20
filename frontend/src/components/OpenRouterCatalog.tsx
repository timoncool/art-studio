import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, Bot } from "lucide-react";
import { syncCloud, type Snapshot } from "../lib/cloudSync";

import { sortCloudModels } from "../lib/cloudModels";

function restriction(reason?: string | null) {
  switch (reason) {
    case "noApi": return "cloudList.noApi";
    case "vector": return "cloudList.vector";
    case "noPrompt": return "cloudList.noPrompt";
    case "noPrice": return "cloudList.noPrice";
    default: return "cloudList.unsupported";
  }
}

export default function OpenRouterCatalog({ onAssistant }: { onAssistant?: () => void }) {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  useEffect(() => {
    let active = true;
    void syncCloud(attempt > 0).then(data => {
      if (active) { setSnapshot(data); setFailed(!!data.stale); setBusy(false); }
    }, () => { if (active) { setFailed(true); setBusy(false); } });
    return () => { active = false; };
  }, [attempt]);
  const forms = sortCloudModels(snapshot?.models ?? []);
  const shown = forms.filter(m => (m.name + " " + m.model).toLowerCase().includes(query.trim().toLowerCase()));
  const priced = forms.filter(m => !m.display_only_reason).length;
  return <section className="mt-3 space-y-2 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <span role="status" className="flex-1 basis-48">
        {busy ? t("cloudList.loading") : snapshot && t("cloudList.status", { total: forms.length, priced })}
      </span>
      <button type="button" className="cr-chip cr-small" disabled={busy || snapshot?.offline}
        onClick={() => { setBusy(true); setFailed(false); setAttempt(a => a + 1); }}>
        <RefreshCw className={busy ? "motion-safe:animate-spin" : ""} size={13} />{t("cloudList.refresh")}
      </button>
      {onAssistant && <button type="button" className="cr-chip cr-small" onClick={onAssistant}><Bot size={14} />{t("cloudList.chat")}</button>}
    </div>
    {failed && <p role="alert" className="text-[var(--color-warn)]">{t("cloudList.error")}</p>}
    {snapshot?.offline && <p className="text-[var(--color-muted)]">{t("cloudList.offline")}</p>}
    {forms.length > 0 && <details>
      <summary className="cursor-pointer py-1 text-[var(--color-accent)]">{t("cloudList.title")}</summary>
      <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={t("cloudList.search")}
        aria-label={t("cloudList.search")} className="my-2 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-2" />
      <ul className="max-h-64 overflow-y-auto divide-y divide-[var(--color-border)]">
        {shown.map(m => <li key={m.model} className="py-2 pr-2">
          <details>
            <summary className="cursor-pointer break-words">{m.name}</summary>
            <div className="mt-1 space-y-1 text-[var(--color-muted)]">
              <code className="break-all">{m.model}</code>
              {m.fields.filter(f => f.type !== "media").map(field => <div key={field.key} className="break-words">
                {field.label || field.key}{field.options?.length ? " · " + field.options.map(o => o.label).join(", ")
                  : field.min != null && field.max != null ? " · " + field.min + "–" + field.max : ""}
              </div>)}
            </div>
          </details>
          <p className="mt-1 text-[11px] text-[var(--color-muted)]">{m.display_only_reason ? t(restriction(m.restriction)) : t("cloudList.priced")}</p>
        </li>)}
        {!shown.length && <li className="py-2">{t("cloudList.none")}</li>}
      </ul>
    </details>}
  </section>;
}
