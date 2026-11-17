import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2, Undo2 } from "lucide-react";
import type { Asset } from "../../lib/catalog";
import { useEscapeLayer } from "../../lib/escape";
import { fmtBytes } from "../../lib/format";
import { useAssets } from "./assetsStore";
import { deleteArmsIn } from "./modelsLogic";

/** The question before a file's deletion: what it frees; the focus is on Cancel and Delete can be pressed only after a pause, so a key held down deletes nothing. */
export function DeleteConfirm({ asset }: { asset: Asset }) {
  const { t } = useTranslation();
  const close = () => useAssets.getState().askDelete(null);
  useEscapeLayer(close);
  const [shownAt] = useState(() => Date.now());
  const [armed, setArmed] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const textId = useId();
  useEffect(() => { cancel.current?.focus(); }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => setArmed(true), deleteArmsIn(shownAt, Date.now()));
    return () => window.clearTimeout(timer);
  }, [shownAt]);
  return (
    <div className="md-key-scrim" onClick={close}>
      <div className="md-dialog" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={textId} onClick={(event) => event.stopPropagation()}>
        <b id={titleId} className="md-dialog-name">{t("models.delete.title", { name: asset.name })}</b>
        <p id={textId} className="md-quiet">{t("models.delete.frees", { size: fmtBytes(asset.bytes) })} {t("models.delete.toBin")}</p>
        <p className="md-quiet mono">{asset.file}</p>
        <div className="md-acts end">
          <button ref={cancel} type="button" className="md-btn" onClick={close}>{t("common.cancel")}</button>
          <button type="button" className="md-btn danger" disabled={!armed} onClick={() => useAssets.getState().stage(asset)}><Trash2 size={14} />{t("models.delete.confirm")}</button>
        </div>
      </div>
    </div>
  );
}

/** "Deleted · Undo" for each file whose deletion can still be taken back. */
export function UndoToasts() {
  const { t } = useTranslation();
  const staged = useAssets((s) => s.staged);
  if (staged.length === 0) return null;
  return (
    <div className="md-toasts" role="status">
      {staged.map(({ asset }) => (
        <div key={asset.id} className="md-toast">
          <span>{t("models.delete.done", { name: asset.name })}</span>
          <button type="button" className="md-btn" onClick={() => useAssets.getState().undo(asset.id)}><Undo2 size={14} />{t("models.delete.undo")}</button>
        </div>
      ))}
    </div>
  );
}
