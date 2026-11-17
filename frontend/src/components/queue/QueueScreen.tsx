import { useTranslation } from "react-i18next";
import { Sparkles } from "lucide-react";
import { useStore } from "../../store";
import QueueView from "./QueueView";
import { useQueue } from "./queueStore";
import "./queue.css";

/** The Queue section: the whole list with its header, the same list the status line's panel slides out. */
export default function QueueScreen() {
  const { t } = useTranslation();
  const empty = useQueue((s) => s.loaded && s.tasks.length === 0);
  return (
    <div className="qu-screen" data-screen="queue">
      <div className="qu-screen-head">
        <h1>{t("queue.title")}</h1>
        {empty && <button type="button" className="qu-btn" onClick={() => useStore.getState().setSection("create")}><Sparkles size={14} />{t("queue.openCreate")}</button>}
      </div>
      <QueueView />
    </div>
  );
}
