import { transferLink } from "../create/imageTransfer";
import { formatNames } from "../../lib/workExport";
import { defaultWorkFormat, exportUrl, rememberFormat, type WorkFormat } from "../../lib/workExport";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { art } from "../../lib/art";
import { useEscapeLayer } from "../../lib/escape";

export default function WorkDownload({ id, task }: { id: string; task?: string | null }) {
  const { t } = useTranslation();
  const chooserId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const chooser = useRef<HTMLSelectElement>(null);
  const [format, setFormat] = useState<WorkFormat>(defaultWorkFormat);
  const [open, setOpen] = useState(false);
  const [withParams, setWithParams] = useState(true);
  const [quality, setQuality] = useState(95);
  const [recording, setRecording] = useState<{ id: string; formats: string[] } | null>(null);
  const animation = recording?.id === id ? recording.formats : null;
  useLayoutEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void fetch(art.progressUrl(id), { method: "HEAD", signal: controller.signal }).then(res => {
      if (!res.ok || controller.signal.aborted) return;
      const formats = (res.headers.get("x-animation-formats") ?? "").split(",").filter(ext => ["gif", "mp4", "webp"].includes(ext));
      setRecording({ id, formats: res.headers.get("content-type") === "image/apng" ? [...formats, "apng"] : ["gif"] });
    }).catch(() => {});
    return () => controller.abort();
  }, [id, open]);
  const [gridTask, setGridTask] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!open || !task) return;
    let live = true;
    void art.works({ task, limit: 2 }).then(page => {
      if (live) setGridTask(page.works.length > 1 ? task : null);
    }).catch(() => { if (live) setGridTask(null); });
    return () => { live = false; };
  }, [open, task]);
  const label = t("viewer.download");

  useEscapeLayer(() => {
    setOpen(false);
    trigger.current?.focus();
  }, open, false);

  useLayoutEffect(() => {
    if (open) chooser.current?.focus();
  }, [open]);

  return (
    <div className="lx-menu-wrap flex" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <button
        ref={trigger}
        type="button"
        className="lx-btn"
        title={label}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? chooserId : undefined}
        onClick={() => {
          setWithParams(true);
          setRecording(null);
          setGridTask(null);
          setOpen(!open);
        }}
      >
        <Download size={18} aria-hidden="true" />
      </button>
      {open && (
        <div id={chooserId} className="lx-menu gap-1" role="group" aria-label={label}>
          <select ref={chooser} aria-label={t("viewer.fileFormat")} value={format}
            className="mx-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-2 text-sm"
            onChange={(e) => {
              const next = e.currentTarget.value as WorkFormat;
              setFormat(next);
              rememberFormat(next);
            }}>
            <option value="original">{t("media.original")}</option>
            <option value="jph">{formatNames.jph}</option>
            <option value="jxl">{formatNames.jxl}</option>
            <option value="webp">{t("viewer.losslessWebp")}</option>
            <option value="png">{formatNames.png}</option>
            <option value="jpg">{formatNames.jpg}</option>
          </select>
          {format === "jpg" && <label className="px-3 text-xs">{t("media.quality")} · {quality}
            <input type="range" min={1} max={100} value={quality} onChange={e => setQuality(+e.target.value)} />
          </label>}
          {format === "original" ? null : format === "jpg" ? <p className="max-w-60 px-2.5 py-2 text-xs">{t("viewer.jpegHint")}</p> : <label className="flex items-center gap-2 px-2.5 py-2 text-sm">
            <input
              type="checkbox"
              checked={withParams}
              onChange={(event) => setWithParams(event.currentTarget.checked)}
            />
            {t("viewer.includeParameters")}
          </label>}
          <a
            className="rounded-md px-2.5 py-2 text-center text-sm hover:bg-surface-2"
            onClick={event => transferLink(event, id)}
            href={exportUrl(art.fileUrl(id), format, withParams, quality)}
            download={format === "original" ? true : id + "." + format}
          >
            {t("viewer.download")}
          </a>
          {animation && <div className="flex items-center gap-2 border-t border-[var(--color-border)] px-2 py-2 text-xs">
            <span>{t("prefs.preview.title")}</span>
            {animation.map(ext =>
              <a key={ext} className="rounded-md px-2 py-1 hover:bg-surface-2"
                onClick={event => transferLink(event, id)}
                href={art.progressUrl(id) + (ext === "apng" ? "" : "." + ext)} download={"steps-" + id + "." + (ext === "apng" ? "png" : ext)}>{ext.toUpperCase()}</a>)}
          </div>}
          {task && gridTask === task && <a className="rounded-md px-2.5 py-2 text-center text-sm hover:bg-surface-2"
            onClick={event => transferLink(event, id)}
            href={art.gridDownloadUrl(id)} download="batch.png">{t("media.grid")}</a>}
        </div>
      )}
    </div>
  );
}
