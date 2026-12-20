import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { FileArchive, Image, X } from "lucide-react";
import { useStore } from "../../store";
import { useTransfers } from "../../lib/transfers";
import { useModelInstall } from "../create/useModelInstall";
import { useAssets } from "./assetsStore";
import { shownJob } from "./modelsLogic";
import DownloadsBar, { type SetupHistory } from "./DownloadsBar";

const refresh = () => { void useAssets.getState().load(); };

export default function TransferList({ history }: { history: SetupHistory }) {
  const { t } = useTranslation();
  const rows = useTransfers(s => s.rows);
  const install = useModelInstall(refresh);
  const active = install.status;
  useEffect(() => { if (active) useAssets.getState().seen(active.active); }, [active]);
  const hasModels = useAssets(s => !!(s.finished.length || s.cancelled.length || s.waiting.length ||
    s.driveProblem || s.cancelProblem || shownJob(s.job, s.aside)));
  const cleared = rows.filter(r => r.status === "done" || r.status === "cancelled").length;
  const enter = () => {
    useStore.getState().setSection("models");
    useTransfers.setState({ downloadsOpen: false });
  };
  return <>
    <DownloadsBar install={install} enterModels={enter} history={history} />
    {!hasModels && !history.rows.length && !install.error && !install.statusError && !rows.length &&
      <p className="transfer-empty">{t("transfers.empty")}</p>}
    {!!rows.length && <section className="md-bar" aria-label={t("transfers.files")}>
      <div className="md-bar-sum">
        <h2 className="md-kick">{t("transfers.files")}</h2><span className="md-grow" />
        {cleared > 0 && <button type="button" className="md-btn" onClick={useTransfers.getState().clear}>
          {t("models.done.clear", { count: cleared })}</button>}
      </div>
      <ul className="md-bar-rows">
        {rows.map(row => <li className="md-bar-row" key={row.id}>
          {row.kind === "image" ? <Image size={16} /> : <FileArchive size={16} />}
          <span className="md-bar-text">
            <b title={row.name}>{row.name}</b>
            <small className={row.status === "failed" ? "bad" : row.status === "done" ? "good" : ""}>
              {row.status === "running" ? t("transfers.saving") : row.status === "cancelled" ? t("models.bar.cancelledMember")
                : row.status === "failed" ? t("create.feed.downloadFailed") : row.kind === "image" ? t("transfers.sent") : t("transfers.exported")}
              {row.total > 1 && <span className="mono">{row.done} / {row.total}</span>}
            </small>
            {row.status === "running" && <progress value={row.done} max={row.total} aria-label={row.name} />}
            {row.error && <small className="md-bar-cause">{row.error}</small>}
          </span>
          {row.status !== "running" && <button type="button" className="md-icon" aria-label={t("models.done.drop")}
            onClick={() => useTransfers.getState().remove(row.id)}><X size={16} /></button>}
        </li>)}
      </ul>
    </section>}
  </>;
}
