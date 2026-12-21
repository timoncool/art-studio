import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, getCoded, sendCoded, SELECTION_CHANGED, type RunMode, type Selection } from "../../lib/api";
import { useUnsaved } from "../../lib/unsaved";

const stages = ["create", "edit", "upscale"] as const;
const routes = ["local", "cloud"] as const;
type Route = (typeof routes)[number];
type Policy = { mode: RunMode; stages: Record<(typeof stages)[number], Route> };
type Snapshot = { policy: Policy; limit: string };
const limitKey = "cloud_daily_limit_usd";

function validPolicy(value: Policy): boolean {
  return !!value && (value.mode === "mixed" || routes.includes(value.mode)) &&
    stages.every(stage => routes.includes(value.stages?.[stage]) &&
      (value.mode === "mixed" || value.stages[stage] === value.mode));
}

function same(a: Policy, b: Policy): boolean {
  return a.mode === b.mode && stages.every(stage => a.stages[stage] === b.stages[stage]);
}

function amount(input: string): string | null {
  const value = input.trim().replace(",", ".");
  if (!/^\d+(?:\.\d{1,6})?$/.test(value) || Number(value) > 10000) return null;
  return String(Number(value));
}

function readLimit(selection: Selection): string {
  const value = selection[limitKey];
  if (value === undefined) return "0";
  // Older API clients could store exponents or sub-microdollar precision.
  const number = typeof value === "string" && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ? Number(value) : NaN;
  const parsed = number >= 0 && number <= 10000 ? String(number) : null;
  if (parsed === null) throw new Error("cloud_limit_invalid");
  return parsed;
}

const control = "min-w-0 max-w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-[13px]";

function Routing({ initial }: { initial: Snapshot }) {
  const { t } = useTranslation();
  const id = useId();
  const [saved, setSaved] = useState(initial);
  const [mode, setMode] = useState(initial.policy.mode);
  const [mixed, setMixed] = useState(initial.policy.stages);
  const [limit, setLimit] = useState(initial.limit);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<"saved" | "limitError" | "routeError" | null>(null);
  const policy: Policy = { mode, stages: mode === "mixed" ? mixed : { create: mode, edit: mode, upscale: mode } };
  const usd = limit === saved.limit ? saved.limit : amount(limit);
  const dirty = !same(policy, saved.policy) || usd !== saved.limit;
  useUnsaved("cloud-routing", dirty);
  const save = async () => {
    if (busy || !dirty || usd === null) return;
    setBusy(true);
    setResult(null);
    let failed: "limitError" | "routeError" = "limitError";
    try {
      // Never commit a cloud route before its requested budget has been acknowledged.
      if (usd !== saved.limit) {
        const actual = await api.setSelection(limitKey, usd);
        if (actual[limitKey] === undefined || readLimit(actual) !== usd) throw new Error("cloud_limit_unconfirmed");
        setSaved(previous => ({ ...previous, limit: usd }));
      }
      if (!same(policy, saved.policy)) {
        failed = "routeError";
        const confirmed = await sendCoded<Policy>("PUT", "/cloud/policy", policy);
        if (!validPolicy(confirmed) || !same(policy, confirmed)) throw new Error("cloud_policy_unconfirmed");
        setSaved({ policy: confirmed, limit: usd });
        window.dispatchEvent(new Event(SELECTION_CHANGED));
        window.dispatchEvent(new Event("art:cloud-models-changed"));
      }
      setResult("saved");
    } catch {
      setResult(failed);
    } finally { setBusy(false); }
  };
  return <fieldset disabled={busy} aria-busy={busy} className="min-w-0 space-y-3">
    <label className="flex flex-wrap items-center justify-between gap-2 text-[13px] font-medium">
      {t("cloudRoutes.mode")}
      <select className={control} value={mode} onChange={e => { setMode(e.target.value as RunMode); setResult(null); }}>
        {([...routes, "mixed"] as const).map(value => <option key={value} value={value}>{t(`home.kicker.${value}`)}</option>)}
      </select>
    </label>
    {mode === "mixed" && <div className="grid gap-2">
      {stages.map(stage => <label key={stage} className="flex flex-wrap items-center justify-between gap-2 text-xs">
        {t(`cloudRoutes.${stage}`)}
        <select className={control} value={mixed[stage]} onChange={e => {
          setMixed({ ...mixed, [stage]: e.target.value as Route });
          setResult(null);
        }}>
          {routes.map(route => <option key={route} value={route}>{t(`home.kicker.${route}`)}</option>)}
        </select>
      </label>)}
    </div>}
    <div data-settings-part="limit" className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
      <label htmlFor={id}>{t("cloudRoutes.limit")}</label>
      <input id={id} className={control + " mono w-32"} inputMode="decimal" value={limit}
        aria-invalid={usd === null} aria-describedby={id + "-hint"}
        onChange={e => { setLimit(e.target.value); setResult(null); }} />
    </div>
    <p id={id + "-hint"} className="text-xs leading-relaxed text-[var(--color-muted)]">{t("cloudRoutes.hint")}</p>
    {usd === null && <p role="alert" className="text-xs text-[var(--color-warn)]">{t("cloudRoutes.invalid")}</p>}
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <button type="button" className="cr-chip cr-small" disabled={!dirty || usd === null || busy} onClick={() => void save()}>
        {t("shell.offline.limitApply")}
      </button>
      {result && <span role={result === "saved" ? "status" : "alert"}>{t(`cloudRoutes.${result}`)}</span>}
    </div>
  </fieldset>;
}

export default function CloudRouting() {
  const { t } = useTranslation();
  const [data, setData] = useState<Snapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void Promise.all([getCoded<Policy>("/cloud/policy"), api.engineSettings()]).then(([policy, settings]) => {
      if (!live) return;
      if (!validPolicy(policy)) throw new Error("cloud_policy_invalid");
      setData({ policy, limit: readLimit(settings.selection) });
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [attempt]);
  return <section data-settings-part="routing" className="mt-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)]/40 p-3">
    {data ? <Routing initial={data} /> : failed ?
      <div role="alert" className="flex flex-wrap items-center gap-2 text-xs">{t("cloudRoutes.loadError")}
        <button type="button" className="cr-chip cr-small" onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>{t("create.prompt.retry")}</button>
      </div> : <p role="status" className="text-xs">{t("lazy.loading")}</p>}
  </section>;
}
