import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2, Undo2 } from "lucide-react";
import type { Asset } from "../../lib/catalog";
import { useEscapeLayer } from "../../lib/escape";
import { fmtBytes } from "../../lib/format";
import { useAssets } from "./assetsStore";
import { deleteArmsIn } from "./modelsLogic";

const NAMED_AT_MOST = 3;

/** The question before the deletion of one file or of several: what it frees; the focus is on Cancel and Delete can be pressed only after a pause, so a key held down deletes nothing. */
export function DeleteConfirm({ assets }: { assets: Asset[] }) {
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
  const bytes = assets.reduce((sum, asset) => sum + asset.bytes, 0);
  return (
    <div className="md-key-scrim" onClick={close}>
      <div className="md-dialog" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={textId} onClick={(event) => event.stopPropagation()}>
        <b id={titleId} className="md-dialog-name">{assets.length === 1 ? t("models.delete.title", { name: assets[0].name }) : t("models.several.titleMany", { count: assets.length })}</b>
        <p id={textId} className="md-quiet">{t("models.delete.frees", { size: fmtBytes(bytes) })} {t("models.delete.toBin")}</p>
        <ul className="md-files-list mono">{assets.map((asset) => <li key={asset.id}>{asset.file}</li>)}</ul>
        <div className="md-acts end">
          <button ref={cancel} type="button" className="md-btn" onClick={close}>{t("common.cancel")}</button>
          <button type="button" className="md-btn danger" disabled={!armed} onClick={() => useAssets.getState().stage(assets)}><Trash2 size={14} />{t("models.delete.confirm")}</button>
        </div>
      </div>
    </div>
  );
}

/** "Deleted · Undo" for the files whose deletion can still be taken back: one line for each of a few, one line for many. Shown by the window's frame, on every screen. */
export function UndoToasts() {
  const { t } = useTranslation();
  const staged = useAssets((s) => s.staged);
  if (staged.length === 0) return null;
  const { undo } = useAssets.getState();
  return (
    <div className="md-toasts frame" role="status">
      {staged.length > NAMED_AT_MOST ? (
        <div className="md-toast">
          <span>{t("models.several.doneMany", { count: staged.length })}</span>
          <button type="button" className="md-btn" onClick={() => undo(null)}><Undo2 size={14} />{t("models.delete.undo")}</button>
        </div>
      ) : staged.map(({ asset }) => (
        <div key={asset.id} className="md-toast">
          <span>{t("models.delete.done", { name: asset.name })}</span>
          <button type="button" className="md-btn" onClick={() => undo([asset.id])}><Undo2 size={14} />{t("models.delete.undo")}</button>
        </div>
      ))}
    </div>
  );
}
