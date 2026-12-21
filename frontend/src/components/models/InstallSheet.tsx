import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleSlash, Download, ExternalLink, KeyRound, Loader2, TriangleAlert, X } from "lucide-react";
import { named } from "../../lib/a11y";
import type { Entry, FileRef, Peek, Version } from "../../lib/catalog";
import { catalog } from "../../lib/catalogClient";
import { useEscapeLayer } from "../../lib/escape";
import { fmtBytes } from "../../lib/format";
import { useAssets } from "./assetsStore";
import { baseWord, failureView, installCheck, replacedBy, type Family, type FailureView, type OldFile } from "./modelsLogic";
import { useModels } from "./modelsStore";

const HASH_SHOWN = 16;

type HeaderPeek = Peek & { header?: { kind: Peek["kind"] | null } };
type Seen = { key: string; phase: "read"; peek: HeaderPeek } | { key: string; phase: "failed"; problem: FailureView };

/** The question before a file's download: its size against the free space, what it is checked against, what its own header says, and whether the site wants a key. Nothing is fetched until the button is pressed. */
export default function InstallSheet({ entry, version, file, free, families, onClose }: {
  entry: Entry; version: Version; file: FileRef; free: number | null; families: Family[]; onClose: () => void;
}) {
  const { t } = useTranslation();
  useEscapeLayer(onClose);
  const adult = useModels((s) => s.adult || (entry.source === "civitai" && s.opened?.id === entry.id && !!s.opened.red));
  const source = useModels((s) => s.sources.find((one) => one.id === entry.source));
  const bytes = Number.isInteger(file.bytes) && file.bytes > 0 ? file.bytes : 0;
  const statedHash = file.sha256?.trim();
  const sha256 = statedHash && /^[0-9a-f]{64}$/i.test(statedHash) ? statedHash.toLowerCase() : null;
  const check = installCheck({ ...file, bytes, sha256 }, source, free);
  const unchecked = check.missing.length > 0;
  const readable = !unchecked && file.format === "safetensors" && /\.(safetensors|sft)$/i.test(file.name);
  const [seen, setSeen] = useState<Seen | null>(null);
  const start = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const ask = { source: entry.source, entry: entry.id, version: version.id, file: file.name, adult: adult && !!source?.adult_toggle };
  const askKey = JSON.stringify([ask.source, ask.entry, ask.version, ask.file, ask.adult, bytes, sha256]);

  const blocked = unchecked || check.needsKey || check.short > 0;
  useEffect(() => { (blocked ? cancel : start).current?.focus(); }, [blocked]);
  useEffect(() => {
    if (!readable) return;
    let stale = false;
    catalog.peek(ask).then(
      (peek) => { if (!stale) setSeen({ key: askKey, phase: "read", peek }); },
      (problem: unknown) => { if (!stale) setSeen({ key: askKey, phase: "failed", problem: failureView(problem) }); },
    );
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askKey, readable]);

  const base = baseWord(version, families);
  const assets = useAssets((s) => s.assets);
  const [then, setThen] = useState<OldFile>("keep");
  const replaced = replacedBy(entry.versions, version.id);
  const old = assets.filter((asset) => replaced.includes(asset.id));
  const confirm = () => {
    if (blocked) return;
    useAssets.getState().enqueue({ ...ask, accept_unverified: false }, `${entry.name} · ${file.name}`, bytes, entry.url, replaced, old.length > 0 ? then : "ask");
    onClose();
  };
  const preview = readable && seen?.key === askKey ? seen : null;
  const peek = preview?.phase === "read" ? preview.peek : null;
  const traits = peek ? [peek.header?.kind ? t(`models.kind.${peek.header.kind}`) : null, peek.base].filter(Boolean) : [];
  const trainingTags = peek?.triggers.filter((one) => one.from === "header").map((one) => one.word);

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
          <dd className="mono">{bytes > 0 ? fmtBytes(bytes) : t("models.install.notStated")}</dd>
          <dt>{t("downloads.folder")}</dt>
          <dd className={`mono${check.short > 0 ? " bad" : ""}`}>{free === null ? t("downloads.freeUnknown") : t("downloads.free", { size: fmtBytes(free) })}</dd>
          <dt>{t("models.install.hash")}</dt>
          <dd className="mono">{sha256 ? sha256.slice(0, HASH_SHOWN) : t("models.install.notStated")}</dd>
          <dt>{t("models.base")}</dt>
          <dd>{base ?? t("models.install.notStated")}</dd>
          {traits.length > 0 && (
            <>
              <dt>{t("models.install.inFile")}</dt>
              <dd>{traits.join(" · ")}</dd>
            </>
          )}
          {trainingTags && trainingTags.length > 0 && (
            <>
              <dt>{t("lora.trainingTags")}</dt>
              <dd>{trainingTags.join(", ")}</dd>
            </>
          )}
        </dl>
        {readable && !preview && <p className="md-quiet md-inline" role="status"><Loader2 size={14} className="animate-spin" />{t("models.install.reading")}</p>}
        {preview?.phase === "failed" && <p className="md-quiet">{t("models.install.unread", { why: preview.problem.text ?? t("models.error.offline") })}</p>}
        {!version.family && <p className="md-missing"><CircleSlash size={14} />{t("models.noRecipe")}</p>}
        {unchecked && (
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
          <a className="md-btn" href={entry.url} target="_blank" rel="noreferrer"><ExternalLink size={14} />{t("models.openSite")}</a>
          <button ref={cancel} type="button" className="md-btn" onClick={onClose}>{t("common.cancel")}</button>
          <button ref={start} type="button" className="md-btn main" disabled={blocked} onClick={confirm}>
            <Download size={14} />
            {bytes > 0 ? t("models.install.start", { size: fmtBytes(bytes) }) : t("setup.downloadOne")}
          </button>
        </div>
      </div>
    </div>
  );
}
