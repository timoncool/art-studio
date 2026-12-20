import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, LayoutGrid, List, Power, Search, Star, X } from "lucide-react";
import { art, type Asset } from "../../../../lib/art";
import { fmtBytes } from "../../../../lib/format";
import { useStore } from "../../../../store";
import RichText from "../../../RichText";
import Cover from "../../../models/Cover";
import { blurRadius } from "../../../models/modelsLogic";
import { useModels } from "../../../models/modelsStore";
import { useCreate } from "../../createStore";
import { coverOf } from "./cover";
import { activationWords } from "../../../../lib/catalog";
import { fitOf, folderOf, groupJump, pickerGroups, stops, type Fit, type Pick } from "./logic";
import { useLora } from "./store";
import { speedOf } from "./speed";
import "../../../models/models.css";

const TILE = 168;

function Reason({ fit, asset, model }: { fit: Fit; asset: Asset; model: string }) {
  const { t } = useTranslation();
  if (fit === "unsupported") return <>{t("lora.reason.unsupported", { model })}</>;
  if (fit === "wrong_family") return <>{t("lora.reason.wrongFamily", { base: asset.base ? asset.base : asset.family ? asset.family : "", model })}</>;
  if (fit === "unknown") return <>{t("lora.reason.unknown")}</>;
  return null;
}

function Detail({ pick, modelName, apply }: { pick: Pick; modelName: string; apply: (pick: Pick) => void }) {
  const { t } = useTranslation();
  const { asset, fit } = pick;
  const words = activationWords(asset.triggers);
  const entry = useLora((s) => s.entries.find((one) => one.asset === asset.id));
  const [n, setN] = useState<number | null>(null);
  const shown = asset.examples.find((example) => example.n === n) ?? (asset.examples.length > 0 ? asset.examples[0] : null);
  const adult = useModels((s) => s.adult);
  const label = entry ? (entry.enabled ? t("lora.picker.switchOff") : t("lora.picker.switchOn")) : t("lora.picker.add");
  return (
    <aside className="lr-detail" aria-label={asset.name}>
      <b className="lr-detail-name">{asset.name}</b>
      <small className="lr-muted">{asset.base ? t("lora.for", { base: asset.base }) : t("lora.baseUnknown")} · {t("lora.size", { size: fmtBytes(asset.bytes) })}</small>
      {fit !== "ok" && <p className={`lr-reason${stops(fit) ? " bad" : ""}`}><Reason fit={fit} asset={asset} model={modelName} /></p>}
      {asset.description && <RichText className="lr-text" text={asset.description} />}
      {words.length > 0 && (
        <div className="lr-chips" aria-label={t("lora.triggers")}>
          {words.map((word) => <span key={word} className="md-chip">{word}</span>)}
        </div>
      )}
      {asset.examples.length === 0 ? <p className="lr-muted">{t("lora.picker.noExamples")}</p> : (
        <>
          <div className="lr-examples" role="list" aria-label={t("lora.picker.examples")}>
            {asset.examples.map((example) => (
              <button key={example.n} type="button" role="listitem" className={`lr-example${shown?.n === example.n ? " on" : ""}`} aria-pressed={shown?.n === example.n}
                title={example.prompt ? example.prompt : t("lora.picker.noPrompt")} onClick={() => setN(example.n)}>
                <img src={art.assetExampleUrl(asset.id, example.n)} alt="" loading="lazy" draggable={false}
                  style={blurRadius(example.adult_level, 64, adult) > 0 ? { filter: `blur(${blurRadius(example.adult_level, 64, adult)}px)` } : undefined} />
              </button>
            ))}
          </div>
          {shown && <p className="lr-prompt mono">{shown.prompt ? shown.prompt : t("lora.picker.noPrompt")}</p>}
        </>
      )}
      <button type="button" className="cr-main lr-apply" disabled={stops(fit)} onClick={() => apply(pick)}>{label}</button>
    </aside>
  );
}

export default function Picker({ quick, inline = false }: { quick: boolean; inline?: boolean }) {
  const { t } = useTranslation();
  const allAssets = useLora((s) => s.assets);
  const assets = useMemo(() => allAssets.filter((a) => !speedOf(a.id)), [allAssets]);
  const phase = useLora((s) => s.phase);
  const error = useLora((s) => s.error);
  const favorites = useLora((s) => s.favorites);
  const [likedOnly, setLikedOnly] = useState(false);
  const recent = useLora((s) => s.recent);
  const entries = useLora((s) => s.entries);
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const adult = useModels((s) => s.adult);
  const [view, setView] = useState<"grid" | "list">(quick ? "list" : "grid");
  const [text, setText] = useState("");
  const [cursor, setCursor] = useState(0);
  const [said, setSaid] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState("all");
  const folders = useMemo(() => [...new Set(assets.map(folderOf))].sort((a, b) => a.localeCompare(b)), [assets]);
  const filter = category.startsWith("folder:") && !folders.includes(category.slice(7)) ? "all" : category;
  const groups = useMemo(() => pickerGroups(assets.filter((asset) =>
    (!likedOnly || favorites.includes(asset.id)) &&
    (filter === "all" || (filter === "compatible" ? !!model && fitOf(model, asset.family, asset.also_fits) === "ok" : filter === "folder:" + folderOf(asset)))
  ), model, text, recent), [assets, favorites, filter, likedOnly, model, text, recent]);
  const items = useMemo(() => groups.flatMap((group) => group.picks), [groups]);
  const dialog = useRef<HTMLDivElement>(null);
  const at = Math.max(0, Math.min(cursor, items.length - 1));
  const modelName = model ? model.name : "";
  const close = () => { if (!inline) useLora.getState().close(); };
  const request = useRef(0);
  // Clear the previous model's refusal at the switch, not after rendering:
  // an option activated in this same turn can already have a new refusal.
  useEffect(() => {
    const invalidate = () => { request.current++; };
    const stop = useCreate.subscribe((state, before) => {
      if (state.modelId === before.modelId && state.models === before.models) return;
      const next = state.models.find(card => card.id === state.modelId);
      const prior = before.models.find(card => card.id === before.modelId);
      if (next?.id === prior?.id && next?.family === prior?.family && next?.caps.lora === prior?.caps.lora) return;
      invalidate();
      setSaid(null);
    });
    return () => { stop(); invalidate(); };
  }, []);
  const browse = async () => {
    if (!model?.caps.lora) return;
    const token = ++request.current;
    const stillCurrent = () => {
      const { modelId, models } = useCreate.getState();
      return request.current === token && useStore.getState().section === "create" &&
        modelId === model.id && models.some(card => card.id === modelId && card.family === model.family && card.caps.lora);
    };
    const ok = await useModels.getState().browseLoras(model.family, stillCurrent);
    if (!stillCurrent()) return;
    if (!ok) { setSaid(t("lora.picker.noCatalog")); return; }
    close();
    useStore.getState().setSection("models");
  };
  const download = model?.caps.lora
    ? <button type="button" className="cr-chip" onClick={() => void browse()}>{t("lora.picker.browse", { model: modelName })}</button>
    : <span className="lr-muted">{t("lora.reason.unsupported", { model: modelName })}</span>;
  useEffect(() => {
    if (inline) return;
    const before = document.activeElement;
    input.current?.focus();
    return () => { if (before instanceof HTMLElement) before.focus(); };
  }, [inline]);
  useEffect(() => {
    if (inline) return;
    dialog.current?.querySelector(`[data-lora-index="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at, view, inline]);
  const apply = ({ asset }: Pick) => {
    const { models, modelId } = useCreate.getState();
    const currentModel = models.find((card) => card.id === modelId);
    const fit = fitOf(currentModel, asset.family, asset.also_fits);
    if (currentModel && stops(fit)) {
      setSaid(fit === "unsupported" ? t("lora.reason.unsupported", { model: currentModel.name }) : t("lora.reason.wrongFamily", { base: asset.base || asset.family || "", model: currentModel.name }));
      return;
    }
    const lora = useLora.getState();
    if (lora.entries.some((entry) => entry.asset === asset.id)) {
      lora.toggle(asset.id);
    } else {
      const refusal = lora.add(asset);
      if (refusal) {
        setSaid(t(refusal.key, refusal.values ?? {}));
        return;
      }
    }
    close();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return;
    const inField = event.target instanceof HTMLInputElement;
    const option = event.target instanceof HTMLElement && event.target.getAttribute("role") === "option" ? event.target : null;
    const moveTo = (index: number) => {
      setCursor(index);
      if (option) dialog.current?.querySelector<HTMLButtonElement>(`[data-lora-index="${index}"]`)?.focus({ preventScroll: true });
    };
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key === "Tab") {
      const tabbable = [...(dialog.current?.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])") ?? [])];
      const first = tabbable[0];
      const last = tabbable[tabbable.length - 1];
      if (first && last && event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (first && last && !event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      return;
    }
    if ((!option && !inField) || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (items.length > 0) {
        moveTo(event.key === "ArrowDown" ? Math.min(items.length - 1, at + 1) : Math.max(0, at - 1));
      }
      setSaid(null);
      return;
    }
    if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && (!inField || text === "")) {
      event.preventDefault();
      if (items.length > 0) moveTo(groupJump(groups, at, event.key === "ArrowRight" ? 1 : -1));
      setSaid(null);
      return;
    }
    if (event.key !== "Enter") return;
    if (inField && items[at]) { event.preventDefault(); apply(items[at]); return; }
    const target = option ? items[Number(option.dataset.loraIndex)] : undefined;
    if (target) { event.preventDefault(); apply(target); }
  };
  const mark = (pick: Pick) => {
    const entry = entries.find((one) => one.asset === pick.asset.id);
    if (!entry) return null;
    return <span className={`lr-mark${entry.enabled ? " on" : ""}`}>{entry.enabled ? <Check size={12} /> : <Power size={12} />}{entry.enabled ? t("lora.picker.added") : t("lora.picker.off")}</span>;
  };
  const body = () => {
    if (phase === "error") {
      return (
        <div className="lr-state bad" role="alert">
          <p>{t("lora.picker.error", { error: error ? error : "" })}</p>
          <button type="button" className="cr-chip" onClick={() => void useLora.getState().load()}>{t("lora.picker.retry")}</button>
        </div>
      );
    }
    if (phase !== "ready" && assets.length === 0) return <div className="lr-skeleton" aria-busy="true" aria-label={t("lora.picker.loading")}>{[0, 1, 2, 3].map((one) => <i key={one} />)}</div>;
    if (assets.length === 0) {
      return (
        <div className="lr-state">
          {!allAssets.length && <p><b>{t("lora.picker.empty")}</b></p>}
          {download}
        </div>
      );
    }
    if (items.length === 0) {
      return (
        <div className="lr-state">
          <p>{t("lora.picker.nothing", { text })}</p>
          <button type="button" className="cr-chip" onClick={() => { setText(""); setLikedOnly(false); setCategory("all"); input.current?.focus(); }}>{t("lora.picker.reset")}</button>
        </div>
      );
    }
    const item = (pick: Pick, index: number) => {
          const { asset, fit } = pick;
          const grey = stops(fit);
          const level = asset.examples.length > 0 ? asset.examples[0].adult_level : 0;
          const hint = asset.examples.length > 0 && asset.examples[0].prompt ? asset.examples[0].prompt : null;
          const common = inline ? {
            "aria-disabled": grey,
            "aria-pressed": !!entries.find(entry => entry.asset === asset.id)?.enabled,
            onClick: () => { setSaid(null); apply(pick); },
          } : { role: "option" as const, "aria-selected": index === at, "data-lora-index": index,
            onFocus: () => setCursor(index), onClick: () => { setCursor(index); setSaid(null); } };
          return view === "grid" ? (
            <button key={asset.id} type="button" {...common} className={`md-tile lr-card${grey ? " grey" : ""}${!inline && index === at ? " cursor" : ""}`}>
              <Cover media={coverOf(asset)} blur={blurRadius(level, TILE, adult)} label={asset.name} />
              <span className="lr-top">{mark(pick)}</span>
              {hint && <span className="lr-hint mono">{hint}</span>}
              <span className="md-cap">
                {asset.base && <span className="md-chips"><span className="md-chip">{asset.base}</span></span>}
                <b>{asset.name}</b>
                {fit !== "ok" && <small><Reason fit={fit} asset={asset} model={modelName} /></small>}
              </span>
            </button>
          ) : (
            <button key={asset.id} type="button" {...common} className={`lr-row${grey ? " grey" : ""}${!inline && index === at ? " cursor" : ""}`}>
              <span className="lr-thumb"><Cover media={coverOf(asset)} blur={blurRadius(level, 40, adult)} label="" /></span>
              <span className="lr-row-text"><b>{asset.name}</b><small>{fit !== "ok" ? <Reason fit={fit} asset={asset} model={modelName} /> : asset.base}</small></span>
              <span className="lr-row-size mono">{fmtBytes(asset.bytes)}</span>
              {mark(pick)}
            </button>
          );
    };
    let offset = 0;
    return (
      <div role={inline ? "group" : "listbox"} aria-label={t("create.layer.lora")}>
        {groups.map((group) => {
          const first = offset;
          offset += group.picks.length;
          const title = group.recent ? t("lora.picker.recent") : group.folder ? group.folder : t("lora.picker.loose");
          return (
            <section key={group.id} role="group" aria-label={title} className="lr-group">
              <h3 className="lr-group-title">{title}</h3>
              <div className={view === "grid" ? "md-grid lr-grid" : "lr-list"} style={{ "--md-tile": `${TILE}px` } as React.CSSProperties}>
                {group.picks.map((pick, index) => !inline ? item(pick, first + index) : (
                  <div key={pick.asset.id} className="lr-favorite-tile">
                    {item(pick, first + index)}
                    <button type="button" className="cr-icon" aria-pressed={favorites.includes(pick.asset.id)}
                      aria-label={`${t("prompts.style.favorite")} · ${pick.asset.name}`} title={t("prompts.style.favorite")}
                      onClick={() => useLora.getState().toggleFavorite(pick.asset.id)}><Star size={14} /></button>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    );
  };
  if (inline) return <div className="cr-inline-loras">
    {assets.length > 0 && <div className="cr-catalog-search">
      <input type="search" ref={input} className="cr-input" value={text} placeholder={t("lora.picker.search")} aria-label={t("lora.picker.search")} onChange={event => { setText(event.target.value); setSaid(null); }} />
      <button type="button" className="cr-icon lr-favorites" title={t("prompts.style.likedOnly")} aria-label={t("prompts.style.likedOnly")}
        aria-pressed={likedOnly} onClick={() => setLikedOnly(!likedOnly)}><Star size={16} /></button>
      <button type="button" className="cr-icon" title={t("lora.picker.title")} aria-label={t("lora.picker.title")} onClick={() => useLora.getState().open(false)}><LayoutGrid size={16} /></button>
    </div>}
    {said && <div className="lr-reason" role="status">{said}</div>}
    {assets.length > 0 && <select className="cr-input cr-category" aria-label={t("create.assetCategory.label")}
      value={filter} onChange={event => { setCategory(event.target.value); setSaid(null); }}>
      <option value="all">{t("create.assetCategory.all")}</option>
      <option value="compatible">{t("create.assetCategory.compatible")}</option>
      {folders.map(folder => <option key={folder} value={"folder:" + folder}>{folder || t("lora.picker.loose")}</option>)}
    </select>}
    <div className="cr-inline-assets">{body()}</div>
    {assets.length > 0 && download}
  </div>;
  const shown = items.length > 0 ? items[at] : null;
  return (
    <div className="lr-scrim" onClick={close}>
      <div role="dialog" aria-modal="true" aria-labelledby="lora-picker-title" className="lr-dialog" ref={dialog} onClick={(event) => event.stopPropagation()} onKeyDown={onKey}>
        <div className="lr-head">
          <b id="lora-picker-title">{t("lora.picker.title")}</b>
          <label className="lr-search">
            <Search size={14} aria-hidden="true" />
            <input ref={input} className="cr-input" value={text} placeholder={t("lora.picker.search")} aria-label={t("lora.picker.search")} onChange={(event) => { setText(event.target.value); setCursor(0); setSaid(null); }} />
          </label>
          <span className="cr-seg" role="group" aria-label={t("lora.picker.view")}>
            <button type="button" className={view === "grid" ? "on" : ""} aria-pressed={view === "grid"} title={t("lora.picker.grid")} aria-label={t("lora.picker.grid")} onClick={() => setView("grid")}><LayoutGrid size={14} /></button>
            <button type="button" className={view === "list" ? "on" : ""} aria-pressed={view === "list"} title={t("lora.picker.list")} aria-label={t("lora.picker.list")} onClick={() => setView("list")}><List size={14} /></button>
          </span>
          <button type="button" className="cr-icon" title={t("a11y.close")} aria-label={t("a11y.close")} onClick={close}><X size={16} /></button>
        </div>
        {model && !model.caps.lora && <p className="lr-reason bad lr-banner">{t("lora.reason.unsupported", { model: modelName })}</p>}
        <div className="lr-main">
          <div className="lr-results">{body()}</div>
          {shown && <Detail key={shown.asset.id} pick={shown} modelName={modelName} apply={apply} />}
        </div>
        <div className="lr-foot" aria-live="polite">
          {said ? <span className="bad">{said}</span> : <span className="lr-muted">{t("lora.picker.keys")}</span>}
        </div>
      </div>
    </div>
  );
}
