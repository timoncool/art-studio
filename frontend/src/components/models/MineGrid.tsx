import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, RefreshCw, ShieldAlert, TriangleAlert } from "lucide-react";
import { named } from "../../lib/a11y";
import type { ModelCard } from "../../lib/art";
import type { Asset, Media } from "../../lib/catalog";
import { catalog } from "../../lib/catalogClient";
import { fmtBytes } from "../../lib/format";
import { useAssets } from "./assetsStore";
import Cover from "./Cover";
import Failure from "./Failure";
import { ASSET_SORTS, baseWord, blurRadius, columnsFor, KINDS, rowsShown, shownAssets, stepIndex, type Family } from "./modelsLogic";
import { useModels } from "./modelsStore";

const GAP = 12;
const TILE_RATIO = 1.5;
const SKELETONS = 8;

function coverOf(asset: Asset): Media | null {
  if (!asset.cover) return null;
  const adult_level = asset.examples.reduce((most, example) => Math.max(most, example.adult_level), 0);
  return { url: catalog.coverUrl(asset.id, true), preview_url: catalog.coverUrl(asset.id), width: null, height: null, kind: "image", adult_level };
}

function AssetTile({ asset, index, families, tile, adult }: { asset: Asset; index: number; families: Family[]; tile: number; adult: boolean }) {
  const { t } = useTranslation();
  const cover = coverOf(asset);
  const base = baseWord(asset, families);
  return (
    <button type="button" className="md-tile installed" data-tile={`asset:${asset.id}`} data-index={index} aria-label={asset.name} onClick={() => useAssets.getState().open(asset.id)}>
      <Cover media={cover} blur={cover ? blurRadius(cover.adult_level, tile, adult) : 0} label={asset.name} />
      <span className="md-marks">
        {!asset.verified && <span className="md-mark warn" {...named(t("models.own.unverified"))}><ShieldAlert size={14} /></span>}
        {asset.problems.length > 0 && <span className="md-mark warn" {...named(asset.problems.join("\n"))}><TriangleAlert size={14} /></span>}
      </span>
      <span className="md-cap">
        <span className="md-chips">
          <span className="md-chip" title={asset.sub_kind ?? undefined}>{t(`models.kind.${asset.kind}`)}</span>
          {base && <span className="md-chip">{base}</span>}
        </span>
        <b>{asset.name}</b>
        <small className="mono">{fmtBytes(asset.bytes)}</small>
      </span>
    </button>
  );
}

/** The installed files of the sites: a grid that draws only the rows near the scroll position, with the kind, the order and a rescan of the folders. */
export default function MineGrid({ families, word, scroller, chosen, onReset }: {
  families: Family[]; word: string; scroller: RefObject<HTMLDivElement | null>;
  /** The set the Create screen has: the files can be narrowed to the ones that suit it. */
  chosen: Pick<ModelCard, "name" | "family"> | undefined;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  const assets = useAssets((s) => s.assets);
  const phase = useAssets((s) => s.phase);
  const problem = useAssets((s) => s.problem);
  const deleteProblem = useAssets((s) => s.deleteProblem);
  const scanning = useAssets((s) => s.scanning);
  const pending = useAssets((s) => s.pending);
  const kind = useAssets((s) => s.kind);
  const sort = useAssets((s) => s.sort);
  const staged = useAssets((s) => s.staged);
  const sources = useModels((s) => s.sources);
  const tile = useModels((s) => s.tile);
  const adult = useModels((s) => s.adult);
  const act = useAssets.getState();
  const grid = useRef<HTMLDivElement>(null);
  const focusOn = useRef<number | null>(null);
  const [view, setView] = useState({ width: 0, top: 0, height: 0 });

  const hidden = useMemo(() => new Set(staged.map((one) => one.asset.id)), [staged]);
  const fits = useAssets((s) => s.fits);
  const family = fits && chosen ? chosen.family : null;
  const shown = useMemo(() => shownAssets(assets, kind, word, sort, hidden, family), [assets, kind, word, sort, hidden, family]);
  const bytes = shown.reduce((sum, asset) => sum + asset.bytes, 0);
  const drawn = shown.length > 0;

  useEffect(() => {
    const box = grid.current;
    const scroll = scroller.current;
    if (!box || !scroll) return;
    const measure = () => {
      const next = { width: box.clientWidth, top: Math.max(0, scroll.getBoundingClientRect().top - box.getBoundingClientRect().top), height: scroll.clientHeight };
      setView((now) => (now.width === next.width && now.top === next.top && now.height === next.height ? now : next));
    };
    measure();
    scroll.addEventListener("scroll", measure, { passive: true });
    const watch = new ResizeObserver(measure);
    watch.observe(scroll);
    watch.observe(box);
    return () => { scroll.removeEventListener("scroll", measure); watch.disconnect(); };
  }, [scroller, drawn]);

  const columns = columnsFor(view.width, tile, GAP);
  const rowHeight = ((view.width - GAP * (columns - 1)) / columns) * TILE_RATIO;
  const rows = rowsShown(shown.length, columns, rowHeight, GAP, view.top, view.height);
  const from = rows.first * columns;

  useEffect(() => {
    if (focusOn.current === null) return;
    const target = grid.current?.querySelector<HTMLElement>(`[data-index="${focusOn.current}"]`);
    if (!target) return;
    focusOn.current = null;
    target.focus();
  });

  const onKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const at = Number((event.target as HTMLElement).closest<HTMLElement>("[data-index]")?.dataset.index ?? NaN);
    if (!Number.isInteger(at)) return;
    if (event.key === "Delete") {
      event.preventDefault();
      act.askDelete(shown[at]);
      return;
    }
    const to = stepIndex(at, event.key, columns, shown.length);
    if (to === null) return;
    event.preventDefault();
    const scroll = scroller.current;
    const box = grid.current;
    if (scroll && box) {
      const top = Math.floor(to / columns) * (rowHeight + GAP) - view.top;
      if (top < 0) scroll.scrollBy({ top: top - GAP });
      else if (top + rowHeight > view.height) scroll.scrollBy({ top: top + rowHeight - view.height + GAP });
    }
    focusOn.current = to;
    setView((now) => ({ ...now }));
  };

  return (
    <section className="md-mine">
      <div className="md-row">
        <span className="md-kick">{t("models.own.files")}</span>
        <div className="md-seg" role="group" aria-label={t("models.kindFilter")}>
          {KINDS.map((one) => (
            <button key={one ?? "all"} type="button" aria-pressed={kind === one} className={kind === one ? "on" : ""} onClick={() => act.setKind(one)}>{t(`models.kinds.${one ?? "all"}`)}</button>
          ))}
        </div>
        {chosen && (
          <button type="button" className={`md-pick${fits ? " on" : ""}`} aria-pressed={fits} title={t("models.forChosenHint")} onClick={() => act.setFits(!fits)}>{t("models.forChosen", { name: chosen.name })}</button>
        )}
        <select className="md-select" value={sort} aria-label={t("models.sortLabel")} onChange={(event) => { const next = ASSET_SORTS.find((one) => one === event.target.value); if (next) act.setSort(next); }}>
          {ASSET_SORTS.map((one) => <option key={one} value={one}>{t(`models.own.sort.${one}`)}</option>)}
        </select>
        <span className="md-grow" />
        {shown.length > 0 && <span className="md-quiet mono">{t("models.own.sum", { count: shown.length, size: fmtBytes(bytes) })}</span>}
        <button type="button" className="md-btn" disabled={scanning} title={t("models.own.rescanHint")} onClick={() => { void act.rescan(); }}>
          {scanning ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}{t("models.own.rescan")}
        </button>
      </div>
      {pending.length > 0 && <p className="md-quiet" role="status">{t("models.own.pending", { count: pending.length })}</p>}
      {problem && <Failure row view={problem} onRetry={() => { void act.load(); }} />}
      {deleteProblem && <p className="md-note bad" role="alert">{t("models.delete.failed", { why: deleteProblem.text ?? t("models.error.offline") })}</p>}
      {phase === "loading" && assets.length === 0 && (
        <div className="md-grid" role="status" aria-label={t("models.loading")}>
          {Array.from({ length: SKELETONS }, (_, at) => <span key={at} className="md-skel" />)}
        </div>
      )}
      {phase === "ready" && assets.length === 0 && (
        <div className="md-empty">
          <div className="md-empty-title">{t("models.own.emptyTitle")}</div>
          <div>{t("models.own.emptyHint")}</div>
          <div className="md-acts">
            {sources.map((source) => <button key={source.id} type="button" className="md-btn" onClick={() => useModels.getState().setTab(source.id)}>{t("models.own.find", { site: source.name })}</button>)}
          </div>
        </div>
      )}
      {assets.length > 0 && shown.length === 0 && (
        <div className="md-empty">
          <div className="md-empty-title">{word.trim() ? t("models.nothingFor", { word: word.trim() }) : t("models.empty.title")}</div>
          <button type="button" className="md-btn" onClick={() => { act.setKind(null); act.setFits(false); onReset(); }}>{t("models.resetFilters")}</button>
        </div>
      )}
      {shown.length > 0 && (
        <div ref={grid} className="md-vgrid" onKeyDown={onKey}>
          <div style={{ height: rows.before }} />
          <div className="md-grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {shown.slice(from, (rows.last + 1) * columns).map((asset, at) => <AssetTile key={asset.id} asset={asset} index={from + at} families={families} tile={tile} adult={adult} />)}
          </div>
          <div style={{ height: rows.after }} />
        </div>
      )}
    </section>
  );
}
