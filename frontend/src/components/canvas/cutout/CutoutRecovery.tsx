import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useCanvas, type CanvasTab } from "../canvasStore";

export default function CutoutRecovery({ tab }: { tab: CanvasTab }) {
  const { t } = useTranslation();
  const hint = useId();
  return (
    <label className="cr-check cv-fabric-field" title={t("canvas.cutout.recoverHint")}>
      <input type="checkbox" data-cutout-recovery="" checked={tab.recoverCutout !== false} aria-describedby={hint}
        disabled={tab.busy || tab.transitioning || !!tab.previews.size} onChange={event => {
          const state = useCanvas.getState();
          const current = state.tabs[tab.key];
          if (state.active !== tab.key || current?.incarnation !== tab.incarnation || current.busy) return;
          state.changeView(tab.key, { recoverCutout: event.currentTarget.checked });
          if (current.notice?.code === "canvas_cutout_recovery") state.clearNotice(tab.key);
        }} />
      {t("canvas.cutout.recover")}
      <span hidden id={hint}>{t("canvas.cutout.recoverHint")}</span>
    </label>
  );
}
