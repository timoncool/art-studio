import { useTranslation } from "react-i18next";
import { Check, Download, FileSearch, Loader2, RotateCw, Trash2, TriangleAlert, X } from "lucide-react";
import { named } from "../../lib/a11y";
import { fmtBytes } from "../../lib/format";
import { useAssets } from "./assetsStore";
import { picksSum, type Picked } from "./modelsLogic";
import { useModels } from "./modelsStore";
import { usePicks } from "./picksStore";

/** Why a chosen model or file is not sent with the batch, in words. */
function usePickedWords(): (picked: Picked) => string {
  const { t } = useTranslation();
  return (picked) =>
    picked.state === "reading" ? t("models.loading")
    : picked.state === "have" ? t("setup.installed")
    : picked.state === "failed" ? (picked.problem.seconds !== null ? t("models.error.wait", { seconds: picked.problem.seconds }) : picked.problem.text ?? t("models.error.offline"))
    : picked.state === "look" ? (picked.why === "key" ? t("models.needsKey") : picked.why === "unverified" ? t("models.pick.unverified") : t("models.pick.nothing"))
    : fmtBytes(picked.bytes);
}

/** The models and files ticked for a batch: how many, their size against the free space, and one button that sends them to the queue. What needs a person first is listed with the reason. */
export default function SelectionBar({ free }: { free: number | null }) {
  const { t } = useTranslation();
  const words = usePickedWords();
  const picks = usePicks((s) => s.picks);
  if (picks.length === 0) return null;
  const sum = picksSum(picks, free);
  const held = picks.filter((one) => one.picked.state !== "ready" && one.picked.state !== "reading");
  const failed = picks.filter((one) => one.picked.state === "failed").length;
  const act = usePicks.getState();

  return (
    <section className="md-bar" aria-label={t("models.pick.title")}>
      <div className="md-bar-sum" aria-live="polite">
        <span className="md-kick">{t("models.pick.title")}</span>
        <span className="mono">{t("models.pick.sum", { count: sum.count, size: fmtBytes(sum.bytes) })}</span>
        {sum.reading > 0 && <span className="md-inline"><Loader2 size={14} className="animate-spin" />{t("models.pick.reading", { count: sum.reading })}</span>}
        <span className="md-grow" />
        <span className={`mono${sum.short > 0 ? " bad" : ""}`}>
          {free === null ? t("downloads.freeUnknown") : sum.short > 0 ? t("downloads.noSpace", { need: fmtBytes(sum.bytes), free: fmtBytes(free) }) : t("downloads.free", { size: fmtBytes(free) })}
        </span>
        {failed > 0 && <button type="button" className="md-btn" onClick={act.retry}><RotateCw size={14} />{t("models.pick.retry", { count: failed })}</button>}
        <button type="button" className="md-btn" onClick={act.clear}>{t("models.pick.clear")}</button>
        <button type="button" className="md-btn main" disabled={sum.ready === 0 || sum.short > 0} onClick={() => act.download()}>
          <Download size={14} />{t("models.pick.download", { count: sum.ready, size: fmtBytes(sum.bytes) })}
        </button>
      </div>
      {held.length > 0 && (
        <ul className="md-bar-rows">
          {held.map((one) => (
            <li key={one.key} className="md-bar-row">
              {one.picked.state === "have" ? <Check size={14} className="good" /> : <TriangleAlert size={14} className="warn" />}
              <span className="md-bar-text">
                <b title={one.name}>{one.name}</b>
                <small className={one.picked.state === "failed" ? "bad" : ""}>{words(one.picked)}</small>
              </span>
              {one.picked.state !== "have" && (
                <button type="button" className="md-btn" onClick={() => { void useModels.getState().open({ source: one.source, id: one.id }); }}><FileSearch size={14} />{t("models.own.page")}</button>
              )}
              <button type="button" className="md-icon" {...named(t("models.menu.unpick"))} onClick={() => act.remove(one.key)}><X size={16} /></button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The installed files ticked in "Mine": how many, what their deletion frees, and the deletion of all of them at once. */
export function MineBar() {
  const { t } = useTranslation();
  const assets = useAssets((s) => s.assets);
  const chosen = useAssets((s) => s.chosen);
  const ticked = assets.filter((asset) => chosen.includes(asset.id));
  if (ticked.length === 0) return null;
  const bytes = ticked.reduce((sum, asset) => sum + asset.bytes, 0);
  return (
    <section className="md-bar" aria-label={t("models.pick.title")}>
      <div className="md-bar-sum" aria-live="polite">
        <span className="md-kick">{t("models.pick.title")}</span>
        <span className="mono">{t("models.several.chosen", { count: ticked.length, size: fmtBytes(bytes) })}</span>
        <span className="md-grow" />
        <button type="button" className="md-btn" onClick={() => useAssets.getState().choose([], null)}>{t("models.pick.clear")}</button>
        <button type="button" className="md-btn danger" onClick={() => useAssets.getState().askDelete(ticked)}><Trash2 size={14} />{t("models.several.deleteChosen")}</button>
      </div>
    </section>
  );
}
