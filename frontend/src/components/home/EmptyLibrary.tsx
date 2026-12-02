import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Box, Download, TriangleAlert } from "lucide-react";
import { CatalogFailure } from "../../lib/catalog";
import { codedText } from "../../lib/errorText";
import { familiesApi, type Overview } from "../../lib/families";
import { fmtBytes } from "../../lib/format";
import { projectsApi } from "../../lib/projectsApi";
import { useSetupStatus } from "../../lib/useSetupStatus";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { useAssets } from "../models/assetsStore";
import { engineBytes, engineOf, recommendedSet } from "../models/familiesLogic";
import { failedDownloads } from "../models/modelsLogic";


/**
 * Home while no model is installed: it says so and installs the set recommended for this computer in one click,
 * naming what the set is for, the card it needs and what is downloaded; a download that failed is counted with the
 * way to the screen that sorts it out.
 */
export default function EmptyLibrary({ reason }: { reason: string | null }) {
  const { t } = useTranslation();
  const setSection = useStore((s) => s.setSection);
  const models = useCreate((s) => s.models);
  const [families, setFamilies] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const read = useCallback(() => {
    familiesApi.overview().then((overview) => { setFamilies(overview); setError(null); }, (problem: unknown) => {
      setError(problem instanceof CatalogFailure ? `${problem.message} (${problem.code})` : codedText(problem));
    });
  }, []);
  const { status, error: statusError, reload } = useSetupStatus(() => {
    read();
    void useCreate.getState().load();
  });
  useEffect(read, [read]);
  const recommended = families && recommendedSet(families);
  const engines = families && recommended && status ? engineOf(families, { set: recommended.id }, models, status.components) : [];
  const set = status && statusError === null && recommended && (!recommended.complete || engines.length > 0) ? recommended : null;
  const onDisk = !!recommended?.complete;
  const job = status ? status.active : null;
  const aside = useAssets((s) => s.aside);
  const waiting = useAssets((s) => s.waiting);
  const running = job?.status === "downloading";
  const failed = failedDownloads(job, aside, waiting);
  const pct = job && job.total > 0 ? Math.round((job.downloaded / job.total) * 100) : 0;
  const install = async () => {
    if (!set || asking) return;
    setAsking(true);
    setError(null);
    try {
      await projectsApi.installSet(set.id);
      reload();
      read();
    } catch (problem) {
      setError(codedText(problem));
    } finally {
      setAsking(false);
    }
  };
  const size = set ? fmtBytes(set.missing_bytes + engineBytes(engines)) : "";
  return (
    <section className="hm-library" aria-label={t("home.library.title")}>
      <Box size={22} aria-hidden="true" />
      <div className="hm-library-text">
        <b>{t("home.library.title")}</b>
        {families && !recommended && <p>{t("home.library.noSet")}</p>}
        {onDisk && reason && <p>{reason}</p>}
        {set && <p>{t("home.library.set", { name: set.name, role: set.role_text })}</p>}
        {set && (
          <p className="pj-muted">
            {set.for_gb.from > 0 && <>{t("home.library.needs", { gb: set.for_gb.from })} · </>}
            {t("home.library.size", { size })}
            {status?.freeBytes != null && <> · {t("home.library.free", { size: fmtBytes(status.freeBytes) })}</>}
          </p>
        )}
        {running && (
          <p className="mono" role="status">{t("home.library.downloading", { pct })}</p>
        )}
        {failed > 0 && (
          <p className="pj-fail" role="alert">
            <TriangleAlert size={14} aria-hidden="true" /> {t("home.library.failed", { count: failed })}{" "}
            <button type="button" className="pj-link" onClick={() => setSection("models")}>{t("home.library.sortOut")}</button>
          </p>
        )}
        {(error ?? statusError) && (
          <p className="pj-fail" role="alert">
            {t("home.library.failedAsk", { detail: error ?? statusError })}{" "}
            <button type="button" className="pj-link" onClick={() => { setError(null); reload(); read(); }}>{t("projects.save.retry")}</button>
          </p>
        )}
      </div>
      {set
        ? <button type="button" className="cr-main" disabled={asking || running} onClick={() => void install()}><Download size={15} aria-hidden="true" /><span>{t("home.library.install", { name: set.name, size })}</span></button>
        : <button type="button" className="cr-chip" onClick={() => setSection("models")}>{t("home.library.toModels")}</button>}
    </section>
  );
}
