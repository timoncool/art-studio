import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { named } from "../../lib/a11y";
import { useEscapeLayer } from "../../lib/escape";
import { useStore } from "../../store";
import QueueView from "./QueueView";
import { useQueue } from "./queueStore";
import "./queue.css";

/** The queue slid out from the status line, over the screen the person is on. */
export default function QueuePanel() {
  const { t } = useTranslation();
  const open = useQueue((s) => s.panelOpen);
  const close = () => useQueue.getState().setPanel(false);
  useEscapeLayer(close, open, false);
  if (!open) return null;
  return (
    <aside className="qu-panel glass-panel anim-pop" role="complementary" aria-label={t("queue.title")}>
      <div className="qu-panel-head">
        <b>{t("queue.title")}</b>
        <span className="qu-grow" />
        <button type="button" className="qu-btn quiet" onClick={() => { close(); useStore.getState().setSection("queue"); }}>{t("queue.openScreen")}</button>
        <button type="button" className="qu-btn icon" {...named(t("queue.closePanel"))} onClick={close}><X size={14} /></button>
      </div>
      <QueueView compact />
    </aside>
  );
}
