import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleSlash, Download, KeyRound, Loader2, TriangleAlert, X } from "lucide-react";
import { named } from "../../lib/a11y";
import type { Entry, FileRef, Peek, Version } from "../../lib/catalog";
import { catalog } from "../../lib/catalogClient";
import { useEscapeLayer } from "../../lib/escape";
import { fmtBytes } from "../../lib/format";
import { useAssets } from "./assetsStore";
import { baseWord, failureView, installCheck, replacedBy, type Family, type FailureView, type OldFile } from "./modelsLogic";
import { useModels } from "./modelsStore";

const HASH_SHOWN = 16;

type Seen = { phase: "none" } | { phase: "reading" } | { phase: "read"; peek: Peek } | { phase: "failed"; problem: FailureView };

/** The question before a file's download: its size against the free space, what it is checked against, what its own header says, and whether the site wants a key. Nothing is fetched until the button is pressed. */
export default function InstallSheet({ entry, version, file, free, families, onClose }: {
  entry: Entry; version: Version; file: FileRef; free: number | null; families: Family[]; onClose: () => void;
}) {
  const { t } = useTranslation();
  useEscapeLayer(onClose);
  const adult = useModels((s) => s.adult);
  const source = useModels((s) => s.sources.find((one) => one.id === entry.source));
  const readable = file.format === "safetensors";
  const [seen, setSeen] = useState<Seen>(readable ? { phase: "reading" } : { phase: "none" });
  const start = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const ask = { source: entry.source, entry: entry.id, version: version.id, file: file.name, adult: adult && !!source?.adult_toggle };
  const askKey = `${ask.source}:${ask.entry}:${ask.version}:${ask.file}:${ask.adult}`;

  // A download that cannot be checked is started only by a press meant for it: Enter right after the sheet opened must not start it.
  const unchecked = file.bytes === 0 || !file.sha256;
  useEffect(() => { (unchecked ? cancel : start).current?.focus(); }, [unchecked]);
  useEffect(() => {
    if (!readable) return;
    let stale = false;
    catalog.peek(ask).then(
      (peek) => { if (!stale) setSeen({ phase: "read", peek }); },
      (problem: unknown) => { if (!stale) setSeen({ phase: "failed", problem: failureView(problem) }); },
    );
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askKey, readable]);

  const check = installCheck(file, source, free);
  const base = baseWord(version, families);
  const blocked = check.needsKey || check.short > 0;
  const assets = useAssets((s) => s.assets);
  const [then, setThen] = useState<OldFile>("keep");
  const replaced = replacedBy(entry.versions, version.id);
  const old = assets.filter((asset) => replaced.includes(asset.id));
  const confirm = () => {
    useAssets.getState().enqueue({ ...ask, accept_unverified: check.missing.length > 0 }, `${entry.name} · ${file.name}`, file.bytes, entry.url, replaced, old.length > 0 ? then : "ask");
    onClose();
  };
  const peek = seen.phase === "read" ? seen.peek : null;

  return (
    <div className="md-key-scrim" onClick={onClose}>
      <div className="md-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(event) => event.stopPropagation()}>
        <div className="md-key-head">
          <span id={titleId} className="md-kick">{t("models.install.title")}</span>
          <button type="button" className="md-icon" {...named(t("a11y.close"))} onClick={onClose}><X size={16} /></button>
        </div>
        <b className="md-dialog-name">{file.name}</b>
        <p className="md-quiet">{entry.name} · {version.name}</p>
        <dl className="md-facts-list">
          <dt>{t("library.size")}</dt>
          <dd className="mono">{file.bytes > 0 ? fmtBytes(file.bytes) : t("models.install.notStated")}</dd>
          <dt>{t("downloads.folder")}</dt>
          <dd className={`mono${check.short > 0 ? " bad" : ""}`}>{free === null ? t("downloads.freeUnknown") : t("downloads.free", { size: fmtBytes(free) })}</dd>
          <dt>{t("models.install.hash")}</dt>
          <dd className="mono">{file.sha256 ? file.sha256.slice(0, HASH_SHOWN) : t("models.install.notStated")}</dd>
          <dt>{t("models.base")}</dt>
          <dd>{base ?? t("models.install.notStated")}</dd>
          {peek && (
            <>
              <dt>{t("models.install.inFile")}</dt>
              <dd>{[t(`models.kind.${peek.kind}`), peek.base].filter(Boolean).join(" · ")}</dd>
              {peek.triggers.length > 0 && (
                <>
                  <dt>{t("models.page.triggers")}</dt>
                  <dd>{peek.triggers.map((one) => one.word).join(", ")}</dd>
                </>
              )}
            </>
          )}
        </dl>
        {seen.phase === "reading" && <p className="md-quiet md-inline" role="status"><Loader2 size={14} className="animate-spin" />{t("models.install.reading")}</p>}
        {seen.phase === "failed" && <p className="md-quiet">{t("models.install.unread", { why: seen.problem.text ?? t("models.error.offline") })}</p>}
        {!version.family && <p className="md-missing"><CircleSlash size={14} />{t("models.noRecipe")}</p>}
        {peek?.family && version.family && peek.family !== version.family && (
          <p className="md-missing"><TriangleAlert size={14} />{t("models.baseDiffers", { file: peek.base ?? peek.family, site: base ?? version.family })}</p>
        )}
        {check.missing.length > 0 && (
          <p className="md-missing"><TriangleAlert size={14} />{t("models.install.unverified", { what: check.missing.map((what) => t(`models.install.missing.${what}`)).join(", ") })}</p>
        )}
        {check.short > 0 && free !== null && <p className="md-missing bad"><TriangleAlert size={14} />{t("downloads.noSpace", { need: fmtBytes(file.bytes), free: fmtBytes(free) })}</p>}
        {check.needsKey && source && (
          <p className="md-missing">
            <KeyRound size={14} />{t("models.needsKey")}
            <button type="button" className="md-more" onClick={() => useModels.getState().setKeysOf(source.id)}>{t("models.keys.open", { site: source.name })}</button>
          </p>
        )}
        {old.length > 0 && (
          <fieldset className="md-old">
            <legend className="md-quiet">{t("models.done.oldTitle", { names: old.map((asset) => asset.name).join(", ") })}</legend>
            <label className="md-pop-check"><input type="radio" name="md-old" checked={then === "keep"} onChange={() => setThen("keep")} /><span>{t("models.done.oldKeepChoice")}</span></label>
            <label className="md-pop-check">
              <input type="radio" name="md-old" checked={then === "bin"} onChange={() => setThen("bin")} />
              <span>{t("models.done.oldBinChoice", { size: fmtBytes(old.reduce((sum, asset) => sum + asset.bytes, 0)) })}</span>
            </label>
          </fieldset>
        )}
        <div className="md-acts end">
          <button ref={cancel} type="button" className="md-btn" onClick={onClose}>{t("common.cancel")}</button>
          <button ref={start} type="button" className="md-btn main" disabled={blocked} onClick={confirm}>
            <Download size={14} />
            {check.missing.length > 0 ? t("models.install.unchecked") : file.bytes > 0 ? t("models.install.start", { size: fmtBytes(file.bytes) }) : t("setup.downloadOne")}
          </button>
        </div>
      </div>
    </div>
  );
}
