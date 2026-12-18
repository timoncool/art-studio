import { formatNames } from "../../lib/workExport";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, X } from "lucide-react";
import { art } from "../../lib/art";
import { extensionOf } from "../create/feedLogic";
import { defaultWorkFormat, exportUrl, type WorkFormat } from "../../lib/workExport";

type Picker = { showSaveFilePicker?: (options:{suggestedName: string}) => Promise<FileSystemFileHandle>; showDirectoryPicker?: (options: {mode: "readwrite"}) => Promise<FileSystemDirectoryHandle> };

export default function BatchExport({ids, disabled, quickZip}: {ids: string[]; disabled: boolean; quickZip?: boolean}) {
  const {t} = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [format, setFormat] = useState<WorkFormat>(defaultWorkFormat);
  const [params, setParams] = useState(true);
  const [quality, setQuality] = useState(95);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const picker = (window as Picker).showDirectoryPicker;
  const title = t("viewer.fileFormat");
  const [confirming,setConfirming] = useState(false);
  async function run(mode: "folder" | "zip" | "convert", direct = false) {
    if (busy || !ids.length) return;
    if (mode === "convert" && !confirming) {setConfirming(true);return;}
    setConfirming(false);
    setBusy(true);
    setProgress("");
    let done = 0;
    let stream: FileSystemWritableFileStream | undefined;
    try {
      // Reject duplicate names before opening a destination or doing partial work.
      if (new Set(ids).size !== ids.length) throw new Error("duplicate ID");
      if (mode === "zip" && ids.length >= 65535) throw new Error("ZIP32");
      const folder = mode === "folder" && picker ? await picker.call(window,{mode:"readwrite"}) : null;
      const dir = folder && await folder.getDirectoryHandle("Art Studio " + crypto.randomUUID(),{create:true});
      const save = (window as Picker).showSaveFilePicker;
      if (mode === "zip" && save && !direct) {
        const target = await save.call(window, {suggestedName: "Art Studio.zip"});
        stream = await target.createWritable();
      }
      const parts: Uint8Array<ArrayBuffer>[] = [];
      const flush = async () => {
        if (stream) {
          for (const part of parts) await stream.write(part);
          parts.length = 0;
        }
      };
      let total = 0;
      const codec = mode === "zip" ? await import("fflate") : null;
      const zip = codec && new codec.Zip((error, chunk) => {
        if (error) throw error;
        total += chunk.length;
        if (total >= 0xffff_ffff || ids.length >= 65535) throw new Error("ZIP32");
        if (!stream && total > 512 * 1024 * 1024) throw new Error("ZIP > 512 MiB");
        parts.push(chunk.slice());
      });
      for (const id of ids) {
        if (mode === "convert") await art.convertWork(id,format);
        else {
          const response = await fetch(exportUrl(art.fileUrl(id),format,params,quality));
          if (!response.ok) throw new Error("HTTP " + response.status);
          const file = await response.blob();
          const ext = extensionOf(file.type);
          if (!ext || !file.size || (format !== "original" && ext !== format)) throw new Error(file.type);
          const name = id + "." + ext;
          if (dir) {
            const handle = await dir.getFileHandle(name,{create:true});
            const writer = await handle.createWritable();
            await file.stream().pipeTo(writer);
          } else if (zip && codec) {
            const entry = new codec.ZipPassThrough(name);
            zip.add(entry);
            entry.push(new Uint8Array(await file.arrayBuffer()),true);
            await flush();
          }
        }
        setProgress(t("media.progress") + " " + (++done) + "/" + ids.length);
      }
      if (zip) {
        zip.end();
        if (stream) {
          await flush();
          await stream.close();
          stream = undefined;
        } else {
          const a = document.createElement("a");
          const url = URL.createObjectURL(new Blob(parts, {type:"application/zip"}));
          a.href = url;
          a.download = "Art Studio.zip";
          document.body.append(a);
          try { a.click(); } finally {
            a.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 30000);
          }
        }
      }
      if (direct) dialog.current?.close();
      setProgress(t("media.done")+" · "+done);
    } catch(error) {
      if (stream) await stream.abort().catch(()=>undefined);
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setProgress(t("media.error")+" "+(mode === "zip" ? 0 : done)+"/"+ids.length+" · "+(error instanceof Error ? error.message : ""));
      }
    } finally {setBusy(false);}
  }
  return <>
    {quickZip && <button type="button" className="cr-chip cr-small" disabled={disabled || busy}
      onClick={() => { dialog.current?.showModal(); void run("zip", true); }}>
      <Download size={14} aria-hidden="true" />{t("media.zip")}
    </button>}
    <button type="button" className="cr-chip cr-small" disabled={disabled || busy} onClick={() => {setProgress("");setConfirming(false);dialog.current?.showModal();}}>
      <Download size={14} aria-hidden="true" />{title}
    </button>
    <dialog ref={dialog} aria-label={title} className="m-auto w-96 max-w-[95vw] rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 text-inherit backdrop:bg-black/60"
      onCancel={e=>{if(busy)e.preventDefault();}} onKeyDown={e=>e.stopPropagation()}>
      <div className="mb-4 flex items-center justify-between"><strong>{title} · {ids.length}</strong>
        <button type="button" className="cr-chip" aria-label={t("a11y.close")} disabled={busy} onClick={()=>dialog.current?.close()}><X size={16}/></button>
      </div>
      {confirming ? <div className="grid gap-3 text-sm"><p>{t("media.confirm")}</p>
        <button type="button" className="cr-chip bad" onClick={()=>void run("convert")}>{t("media.convert")} → {format.toUpperCase()}</button>
        <button type="button" className="cr-chip" autoFocus onClick={()=>setConfirming(false)}>{t("a11y.close")}</button>
      </div> : <fieldset disabled={busy} className="grid gap-3 text-sm">
        <label className="grid gap-1">{t("viewer.fileFormat")}
          <select value={format} className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-2" onChange={e=>setFormat(e.target.value as WorkFormat)}>
            <option value="original">{t("media.original")}</option>
            <option value="jph">{formatNames.jph}</option><option value="jxl">{formatNames.jxl}</option>
            <option value="webp">{t("viewer.losslessWebp")}</option>
            <option value="png">{formatNames.png}</option><option value="jpg">{formatNames.jpg}</option>
          </select>
        </label>
        {format === "jpg" ? <label className="grid">{t("media.quality")} · {quality}<input type="range" min="1" max="100" value={quality} onChange={e=>setQuality(+e.target.value)}/>{t("viewer.jpegHint")}</label>
          : format !== "original" && <label><input type="checkbox" checked={params} onChange={e=>setParams(e.target.checked)}/> {t("viewer.includeParameters")}</label>}
        <div className="flex gap-2">
          <button className="cr-chip" onClick={()=>void run("zip")}>{t("media.zip")}</button>
          {picker && <button className="cr-chip" onClick={()=>void run("folder")}>{t("media.folder")}</button>}
        </div>
        {params && ["jph","jxl","webp"].includes(format) && <button type="button" className="cr-chip" onClick={()=>void run("convert")}>{t("media.convert")} → {format.toUpperCase()}</button>}
      </fieldset>}
      {progress && <p className="mt-3 text-xs" role="status">{progress}</p>}
    </dialog>
  </>;
}
