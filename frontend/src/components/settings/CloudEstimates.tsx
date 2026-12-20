import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { getCoded } from "../../lib/api";

type Estimate = {
  family: string;
  name: string;
  provider: string;
  width: number;
  height: number;
  amount_microusd: string | null;
};
type Report = { catalog_available: boolean; estimates: Estimate[] };

function totalPrice(rate: string | null, count: string, language: string) {
  if (!rate || !/^\d+$/.test(rate) || !/^\d+$/.test(count) || Number(count) < 1 || Number(count) > 256) return null;
  const micros = BigInt(rate) * BigInt(count);
  const dollars = micros / 1000000n;
  const fraction = String(micros % 1000000n).padStart(6, "0").replace(/0{1,4}$/, "");
  const separator = new Intl.NumberFormat(language).formatToParts(0.1).find((p) => p.type === "decimal")!.value;
  return dollars.toLocaleString(language) + separator + fraction + " USD";
}

export default function CloudEstimates() {
  const { t, i18n } = useTranslation();
  const [report, setReport] = useState<Report>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const reload = () => { setFailed(false); setReport(undefined); setAttempt(n => n + 1); };
    window.addEventListener("art:cloud-models-changed", reload);
    return () => window.removeEventListener("art:cloud-models-changed", reload);
  }, []);
  const [family, setFamily] = useState("");
  const [count, setCount] = useState("1");
  useEffect(() => {
    let alive = true;
    void getCoded<Report>("/cloud/estimates").then((value) => {
      if (!alive) return;
      if (typeof value?.catalog_available !== "boolean" || !Array.isArray(value.estimates)) {
        setFailed(true);
        return;
      }
      setReport(value);
      setFamily((value.estimates.find((item) => item.amount_microusd !== null) ?? value.estimates[0])?.family ?? "");
    }, () => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [attempt]);
  const selected = report?.estimates.find((item) => item.family === family);
  const validCount = /^\d+$/.test(count) && Number(count) > 0 && Number(count) <= 256;
  const field = "min-w-0 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-[13px]";
  return <section className="mt-4 space-y-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)]/40 p-3">
    <h4 className="text-[14px] font-semibold">{t("settings.estimate.title")}</h4>
    {failed ? <div role="alert" className="flex flex-wrap items-center gap-2 text-xs">
      {t("settings.estimate.failed")}
      <button type="button" className="cr-chip cr-small" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>
        {t("shell.problem.retry")}
      </button>
    </div> : !report ? <Loader2 size={15} role="status" className="motion-safe:animate-spin" />
      : !selected ? <p className="text-xs text-[var(--color-muted)]">
        {t(report.catalog_available ? "settings.estimate.empty" : "settings.estimate.missing")}
      </p> : <>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid min-w-0 flex-1 basis-48 gap-1 text-xs">{t("settings.estimate.model")}
            <select className={field} value={family} onChange={(e) => setFamily(e.target.value)}>
              {report.estimates.map((item) => <option key={item.family} value={item.family}>
                {item.name} · {item.provider} · {item.width} × {item.height}
              </option>)}
            </select>
          </label>
          <label className="grid gap-1 text-xs">{t("settings.estimate.count")}
            <input type="number" min={1} max={256} step={1} className={field + " w-20"} value={count}
              aria-invalid={!validCount} onChange={(e) => setCount(e.currentTarget.value)} />
          </label>
        </div>
        <output className="block text-sm font-medium tabular-nums">
          {!validCount ? t("settings.estimate.range") :
            totalPrice(selected.amount_microusd, count, i18n.language) ?? t("settings.estimate.unknown")}
        </output>
        <p className="text-xs text-[var(--color-muted)]">{t("settings.estimate.hint")}</p>
      </>}
  </section>;
}
