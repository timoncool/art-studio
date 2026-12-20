import { useEffect, useId, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Download, FolderOpen, Globe, Plus, Search, Trash2, Undo2, Upload, X } from "lucide-react";
import onlinePacks from "../../../data/online-packs.json";
import { api } from "../../../lib/api";
import { art, type ImportConflict } from "../../../lib/art";
import PromptVoice from "../../voice/PromptVoice";
import FaultNote from "./FaultNote";
import { faultOf, type Fault } from "./faults";
import Popover from "./Popover";
import { useAway, useUnsavedDraft } from "./useAway";
import { draftChanged, importCounts, useWildcards, valuesOf, wildcardHint } from "./wildcards";

const CONFLICTS: ImportConflict[] = ["skip", "replace", "keep_both"];
const NOTICE_MS = 10000;
const GITHUB_WILDCARD_PACKS = onlinePacks.wildcards;

type CivitaiItem = Awaited<ReturnType<typeof art.searchCivitaiWildcards>>["items"][number];

function Importer() {
  const { t } = useTranslation();
  const report = useWildcards((s) => s.report);
  const failure = useWildcards((s) => s.importError);
  const importing = useWildcards((s) => s.importing);
  const [path, setPath] = useState("");
  const [url, setUrl] = useState("");
  const [conflict, setConflict] = useState<ImportConflict>("skip");
  const [pickFault, setPickFault] = useState<Fault | null>(null);
  const [civitaiQuery, setCivitaiQuery] = useState("");
  const [civitaiBusy, setCivitaiBusy] = useState(false);
  const [civitaiError, setCivitaiError] = useState<string | null>(null);
  const [civitaiItems, setCivitaiItems] = useState<CivitaiItem[] | null>(null);
  const searchCivitai = async () => {
    setCivitaiBusy(true);
    setCivitaiError(null);
    try {
      const res = await art.searchCivitaiWildcards(civitaiQuery);
      setCivitaiItems(res.items);
    } catch (err) {
      setCivitaiError(err instanceof Error ? err.message : String(err));
    } finally {
      setCivitaiBusy(false);
    }
  };
  const pick = async () => {
    setPickFault(null);
    try {
      const { dir } = await api.pickFolder();
      if (dir) setPath(dir);
    } catch (problem) {
      setPickFault(faultOf(problem));
    }
  };
  const counts = report ? importCounts(report) : null;
  return (
    <>
      <section className="wc-import" aria-label={t("prompts.wildcards.import")} aria-busy={importing}>
        <h4>{t("prompts.wildcards.import")}</h4>
        <div className="wc-row">
          <input className="cr-input mono" value={path} disabled={importing} placeholder={t("prompts.wildcards.importPlaceholder")} aria-label={t("prompts.wildcards.importPlaceholder")} onChange={(event) => setPath(event.target.value)} />
          <button type="button" className="cr-chip cr-small" disabled={importing} onClick={() => void pick()}><FolderOpen size={14} />{t("prompts.wildcards.pickFolder")}</button>
        </div>
        <div className="wc-row">
          <span className="cr-seg" role="group" aria-label={t("prompts.wildcards.conflict")}>
            {CONFLICTS.map((id) => <button key={id} type="button" className={conflict === id ? "on" : ""} aria-pressed={conflict === id} disabled={importing} onClick={() => setConflict(id)}>{t(`prompts.wildcards.conflict_${id}`)}</button>)}
          </span>
          <button type="button" className="cr-chip cr-small" disabled={importing || path.trim() === ""} onClick={() => void useWildcards.getState().importFrom(path, conflict)}><Upload size={14} />{t("prompts.wildcards.importRun")}</button>
        </div>
        {importing && <p className="st-muted" role="status">{t("prompts.wildcards.importing", { path: path.trim() })}</p>}
        {pickFault && <FaultNote fault={pickFault} why={t("prompts.fix.other")} action={{ label: t("create.prompt.retry"), run: () => void pick() }} />}
        {failure && <FaultNote fault={failure} why={t(`prompts.wildcards.fix_${wildcardHint(failure.code)}`)}
          action={{ label: t("create.prompt.retry"), run: () => void useWildcards.getState().importFrom(path, conflict), disabled: importing }} />}
        {report && counts && (
          <div role="status" className="wc-report">
            <p>{t("prompts.wildcards.imported", counts)}</p>
            {report.failed.length > 0 && (
              <ul>{report.failed.map((one) => <li key={`${one.file}:${one.name ?? ""}`} className="bad">{one.file}{one.name ? ` (${one.name})` : ""}: {one.detail}</li>)}</ul>
            )}
          </div>
        )}
      </section>
      <section className="wc-online" aria-label={t("prompts.wildcards.packsTitle")}>
        <h4>{t("prompts.wildcards.packsTitle")}</h4>
        <div className="wc-online-packs">
          {GITHUB_WILDCARD_PACKS.map((pack) => (
            <button key={pack.url} type="button" className="cr-chip cr-small" disabled={importing}
              onClick={() => void useWildcards.getState().importUrl(pack.url, conflict)}>
              <Download size={14} />{pack.label}
            </button>
          ))}
        </div>
        <div className="wc-row">
          <input className="cr-input mono" value={url} disabled={importing} placeholder={t("prompts.wildcards.urlPlaceholder")} aria-label={t("prompts.wildcards.urlPlaceholder")} onChange={(event) => setUrl(event.target.value)} />
          <button type="button" className="cr-chip cr-small" disabled={importing || url.trim() === ""} onClick={() => void useWildcards.getState().importUrl(url, conflict)}><Globe size={14} />{t("prompts.wildcards.download")}</button>
        </div>
        <div className="wc-row">
          <input className="cr-input" value={civitaiQuery} disabled={civitaiBusy || importing} placeholder={t("prompts.wildcards.civitaiSearch")} aria-label={t("prompts.wildcards.civitaiSearch")}
            onChange={(event) => setCivitaiQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void searchCivitai(); } }} />
          <button type="button" className="cr-chip cr-small" disabled={civitaiBusy || importing} onClick={() => void searchCivitai()}>
            <Search size={14} />{t("prompts.wildcards.civitaiTitle")}
          </button>
        </div>
        {civitaiError && <p className="pf-fail" role="alert">{civitaiError}</p>}
        {civitaiItems && (
          <div className="wc-civitai-list">
            {civitaiItems.slice(0, 6).map((item) => (
              <div key={item.id} className="wc-civitai-card">
                <div className="wc-civitai-meta">
                  <b>{item.name}</b>
                  <small>{item.creator ? `${item.creator} · ` : ""}{Math.round(item.size_kb)} {t("units.kb")}</small>
                </div>
                <button type="button" className="cr-chip cr-small" disabled={importing}
                  onClick={() => void useWildcards.getState().importUrl(item.download_url, conflict)}>
                  <Download size={13} />{t("prompts.wildcards.install")}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

function Editor() {
  const valuesId = useId();
  const { t } = useTranslation();
  const { editing, fetching, draft, saving, exists } = useWildcards();
  if (editing === null) return <p className="st-muted wc-pick">{t("prompts.wildcards.pickOne")}</p>;
  const fresh = editing === "";
  return (
    <form className="wc-editor" aria-busy={fetching} onSubmit={(event) => { event.preventDefault(); void useWildcards.getState().save(); }}>
      <label>{t("prompts.wildcards.name")}
        <input className="cr-input mono" value={draft.name} readOnly={!fresh} placeholder={t("prompts.wildcards.namePlaceholder")} autoFocus={fresh}
          onChange={(event) => useWildcards.getState().setDraft({ name: event.target.value })} />
      </label>
      <div className="flex items-center justify-between gap-1">
        <label htmlFor={valuesId}>{t("prompts.wildcards.values")}</label>
        <PromptVoice fieldKey={`wildcard:${editing}:${draft.name}`} value={draft.text} separator={"\n"}
          label={t("prompts.wildcards.values")} disabled={fetching || saving}
          onChange={next => useWildcards.getState().setDraft({ text: next })} />
      </div>
      <textarea id={valuesId} className="cr-input mono wc-values" value={draft.text} spellCheck={false} disabled={fetching} onChange={(event) => useWildcards.getState().setDraft({ text: event.target.value })} />
      <small className="st-muted" role={fetching ? "status" : undefined}>{fetching ? t("prompts.wildcards.reading", { name: editing }) : t("prompts.wildcards.valuesHint", { n: valuesOf(draft.text).length, name: draft.name.trim() === "" ? t("prompts.wildcards.name").toLowerCase() : draft.name.trim() })}</small>
      {exists !== null && (
        <div className="pf-fail" role="alert">
          <span>{t("prompts.wildcards.exists", { name: exists })}</span>
          <button type="button" className="cr-chip cr-small" onClick={() => void useWildcards.getState().edit(exists)}>{t("prompts.wildcards.openExisting")}</button>
        </div>
      )}
      <div className="st-acts">
        <button type="submit" className="cr-main" disabled={saving || fetching || draft.name.trim() === ""}>{t("prompts.wildcards.save")}</button>
        <button type="button" className="cr-chip" onClick={() => useWildcards.getState().cancel()}>{t("prompts.cancel")}</button>
      </div>
    </form>
  );
}

/** The lists the prompt draws from with `__name__`: find, make, change, delete many at once and bring in more from files and folders. */
export default function WildcardsPanel({ anchor, onClose }: { anchor: RefObject<HTMLElement | null>; onClose: () => void }) {
  const { t } = useTranslation();
  const { names, total, text, phase, error, editing, selected, removed, saveError, retry, dropped, removing } = useWildcards();
  const dirty = useWildcards(draftChanged);
  useUnsavedDraft(".wc-pop", dirty);
  useAway(anchor, ".wc-pop", onClose);
  const removedId = removed?.id;
  useEffect(() => {
    if (removedId === undefined) return;
    const timer = window.setTimeout(() => useWildcards.getState().dismiss(), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [removedId]);
  const droppedId = dropped?.id;
  useEffect(() => {
    if (droppedId === undefined) return;
    const timer = window.setTimeout(() => useWildcards.getState().forgetDropped(), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [droppedId]);
  const all = names.length > 0 && selected.length === names.length;
  return (
    <Popover anchor={anchor} className="pf-guide wc-pop" role="dialog" label={t("prompts.wildcards.title")} align="right" focus>
      <div className="pf-head">
        <h3>{t("prompts.wildcards.title")}</h3>
        <button type="button" className="cr-icon" title={t("a11y.close")} aria-label={t("a11y.close")} onClick={onClose}><X size={16} /></button>
      </div>
      <div className="wc-grid">
        <div className="wc-left">
          <label className="st-search"><Search size={14} aria-hidden="true" />
            <input className="cr-input" value={text} placeholder={t("prompts.wildcards.search")} aria-label={t("prompts.wildcards.search")} onChange={(event) => useWildcards.getState().search(event.target.value)} />
          </label>
          <div className="wc-row">
            <button type="button" className="cr-chip cr-small" onClick={() => useWildcards.getState().create()}><Plus size={14} />{t("prompts.wildcards.new")}</button>
            <label className="wc-all"><input type="checkbox" checked={all} disabled={names.length === 0} onChange={(event) => useWildcards.getState().selectAll(event.target.checked)} />{t("prompts.wildcards.all")}</label>
            <button type="button" className="cr-chip cr-small" disabled={removing || selected.length === 0} onClick={() => void useWildcards.getState().removeSelected()}><Trash2 size={14} />{t("prompts.wildcards.deleteSelected", { n: selected.length })}</button>
          </div>
          {phase === "error" && error && (
            <FaultNote fault={error} what={t("prompts.wildcards.loadFailed", { detail: error.detail })} why={t(`prompts.wildcards.fix_${wildcardHint(error.code)}`)}
              action={{ label: t("create.prompt.retry"), run: () => void useWildcards.getState().load() }} />
          )}
          {phase !== "error" && names.length === 0 && (
            <p className="st-muted" aria-busy={phase !== "ready"}>
              {phase !== "ready" ? t("prompts.wildcards.loading") : text.trim() === "" ? t("prompts.wildcards.none") : t("prompts.wildcards.nothing", { text })}
              {phase === "ready" && text.trim() !== "" && <button type="button" className="cr-chip cr-small" onClick={() => useWildcards.getState().resetSearch()}>{t("models.resetFilters")}</button>}
            </p>
          )}
          <ul className="wc-list" aria-label={t("prompts.wildcards.title")}>
            {names.map((one) => (
              <li key={one.name} className={editing === one.name ? "on" : ""}>
                <input type="checkbox" checked={selected.includes(one.name)} aria-label={t("prompts.wildcards.select", { name: one.name })} onChange={() => useWildcards.getState().toggle(one.name)} />
                <button type="button" className="wc-name" onClick={() => void useWildcards.getState().edit(one.name)}><span className="mono">{one.name}</span><small className="st-muted">{t("prompts.wildcards.values_n", { n: one.count })}</small></button>
              </li>
            ))}
          </ul>
          {total > names.length && <small className="st-muted">{t("prompts.wildcards.more", { shown: names.length, total })}</small>}
        </div>
        <div className="wc-right">
          <Editor />
        </div>
      </div>
      {saveError && <FaultNote fault={saveError} why={t(`prompts.wildcards.fix_${wildcardHint(saveError.code)}`)} action={retry ? { label: t("create.prompt.retry"), run: retry } : undefined} />}
      {dropped && (
        <div className="pf-note" role="status">
          <span>{t("prompts.wildcards.draftAside", { name: dropped.draft.name.trim() === "" ? t("prompts.wildcards.unnamed") : dropped.draft.name.trim() })}</span>
          <button type="button" className="cr-chip cr-small" onClick={() => useWildcards.getState().restoreDraft()}><Undo2 size={14} />{t("create.prompt.undo")}</button>
        </div>
      )}
      {removed && (
        <div className="pf-note" role="status">
          <span>{t("prompts.wildcards.deleted", { n: removed.items.length })}</span>
          <button type="button" className="cr-chip cr-small" onClick={() => void useWildcards.getState().undoRemove()}><Undo2 size={14} />{t("create.prompt.undo")}</button>
        </div>
      )}
      <Importer />
    </Popover>
  );
}
