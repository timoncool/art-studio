import { useTranslation } from "react-i18next";
import { TriangleAlert, X } from "lucide-react";
import { named } from "../../lib/a11y";
import { useProjects } from "./projectStore";

/** Who saved the project elsewhere, in the window's words: another window, an agent, another program. */
function savedBy(changedBy: string | null): "window" | "agent" | "other" {
  if (changedBy?.startsWith("window:")) return "window";
  return changedBy === "agent" ? "agent" : "other";
}

/**
 * The lines under the header that belong to the project: the conflict of two saves with its three ways out, what an
 * action did or why it was refused, the way back from a deletion, and the project the window had to leave with its draft.
 */
export default function ProjectBars() {
  const { t } = useTranslation();
  const current = useProjects((s) => s.current);
  const conflict = useProjects((s) => s.conflict);
  const notice = useProjects((s) => s.notice);
  const problem = useProjects((s) => s.problem);
  const again = useProjects((s) => s.again);
  const undo = useProjects((s) => s.undo);
  const status = useProjects((s) => s.status);
  const failure = useProjects((s) => s.failure);
  const lost = useProjects((s) => s.lost);
  const store = useProjects.getState();
  const failed = !!current && status === "failed";
  if (!conflict && !failed && !notice && !problem && !undo && !lost) return null;
  return (
    <div className="pj-bars">
      {lost && (
        <div className="pj-bar bad" role="alert">
          <TriangleAlert size={15} aria-hidden="true" />
          <span className="pj-bar-text">{t(lost.draft ? "projects.lost.bar" : "projects.lost.barNoDraft", { name: lost.name, detail: lost.detail })}</span>
          {lost.draft && <button type="button" className="cr-chip cr-small" onClick={() => store.exportLost()}>{t("projects.conflict.exportDraft")}</button>}
          <button type="button" className="pj-x" {...named(t("projects.dismiss"))} onClick={() => store.set({ lost: null })}><X size={15} /></button>
        </div>
      )}
      {failed && (
        <div className="pj-bar bad" role="alert">
          <TriangleAlert size={15} aria-hidden="true" />
          <span className="pj-bar-text">{t("projects.save.failedBar", { name: current.name, detail: failure })}</span>
          <button type="button" className="cr-chip cr-small" onClick={() => store.retrySave()}>{t("projects.save.retry")}</button>
          <button type="button" className="cr-chip cr-small" onClick={() => void store.takeSaved()}>{t("projects.conflict.takeSaved")}</button>
          <button type="button" className="cr-chip cr-small" onClick={() => store.exportDraft()}>{t("projects.conflict.exportDraft")}</button>
          <button type="button" className="cr-chip cr-small" onClick={() => void store.leaveUnsaved()}>{t("projects.save.leaveUnsaved")}</button>
        </div>
      )}
      {conflict && current && (
        <div className="pj-bar warn" role="alert">
          <TriangleAlert size={15} aria-hidden="true" />
          <span className="pj-bar-text">{t(`projects.conflict.by.${savedBy(conflict.changedBy)}`, { name: current.name })}</span>
          <button type="button" className="cr-chip cr-small" onClick={() => void store.saveAsNew()}>{t("projects.conflict.saveAsNew")}</button>
          <button type="button" className="cr-chip cr-small" onClick={() => void store.takeSaved()}>{t("projects.conflict.takeSaved")}</button>
          <button type="button" className="cr-chip cr-small" onClick={() => store.exportDraft()}>{t("projects.conflict.exportDraft")}</button>
        </div>
      )}
      {problem && (
        <div className="pj-bar bad" role="alert">
          <TriangleAlert size={15} aria-hidden="true" />
          <span className="pj-bar-text">{t(again ? "projects.problemBar" : "projects.problemBarNoRetry", { detail: problem })}</span>
          {again && <button type="button" className="cr-chip cr-small" onClick={() => again()}>{t("projects.save.retry")}</button>}
          <button type="button" className="pj-x" {...named(t("projects.dismiss"))} onClick={() => store.set({ problem: null, again: null })}><X size={15} /></button>
        </div>
      )}
      {notice && (
        <div className="pj-bar" role="status">
          <span className="pj-bar-text">{t(notice.key, notice.values ?? {})}</span>
          <button type="button" className="pj-x" {...named(t("projects.dismiss"))} onClick={() => store.set({ notice: null })}><X size={15} /></button>
        </div>
      )}
      {undo && (
        <div className="pj-bar" role="status">
          <span className="pj-bar-text">{t(undo.words.key, undo.words.values ?? {})}</span>
          <button type="button" className="cr-chip cr-small" onClick={() => store.takeBack()}>{t("projects.undo")}</button>
        </div>
      )}
    </div>
  );
}
