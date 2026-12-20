import { familyCoverMedia } from "../../lib/familyCovers";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, CopyCheck, FileSearch, FolderOpen, Loader2, Maximize2, RefreshCw, ShieldAlert, Sparkles, Square, SquareCheck, TextCursorInput, Trash2, TriangleAlert } from "lucide-react";
import { named } from "../../lib/a11y";
import type { ModelCard } from "../../lib/art";
import type { Asset, Media } from "../../lib/catalog";
import { catalog } from "../../lib/catalogClient";
import { useEscapeLayer } from "../../lib/escape";
import { MODELS_ARROWS, pickKey } from "../../lib/keyStore";
import { activationWords } from "../../lib/catalog";
import { fmtBytes } from "../../lib/format";
import { useAssets } from "./assetsStore";
import Cover from "./Cover";
import Failure from "./Failure";
import { ASSET_SORTS, baseWord, MINE_KEYS, MINE_LOOSE, blurRadius, columnsFor, duplicateCopyCounts, exampleRecipe, KINDS, loraSyntax, menuAt, rowsShown, shownAssets, stepIndex, tilesInFrame, toggled, type Family, type Frame, type MenuAt } from "./modelsLogic";
import { useModels } from "./modelsStore";
import TileMenu, { type MenuItem } from "./TileMenu";
import { addToPrompt, sendToCreate } from "./toCreate";

const GAP = 12;
const DRAG_MIN = 4;
const TILE_RATIO = 1.5;
const SKELETONS = 8;

function arrowOfAction(id: string): string {
  if (id === MODELS_ARROWS.up) return "ArrowUp";
  if (id === MODELS_ARROWS.down) return "ArrowDown";
  if (id === MODELS_ARROWS.left) return "ArrowLeft";
  if (id === MODELS_ARROWS.right) return "ArrowRight";
  throw new Error(`not an arrow action ${id}`);
}

function coverOf(asset: Asset): Media | null {
  if (!asset.cover) return familyCoverMedia(asset.family, asset.id);
  const adult_level = asset.examples.reduce((most, example) => Math.max(most, example.adult_level), 0);
  return { url: catalog.coverUrl(asset.id, true), preview_url: catalog.coverUrl(asset.id), width: null, height: null, kind: "image", adult_level };
}

function AssetTile({ asset, index, families, tile, adult, ticked, copyLabel, onPress, onTick, onMenu }: {
  asset: Asset; index: number; families: Family[]; tile: number; adult: boolean; ticked: boolean; copyLabel: string | undefined;
  onPress: (event: ReactMouseEvent) => void; onTick: (range: boolean) => void; onMenu: (at: MenuAt) => void;
}) {
  const { t } = useTranslation();
  const copyCountId = useId();
  const cover = coverOf(asset);
  const base = baseWord(asset, families);
  return (
    <div className="md-tilebox">
      <button type="button" className={`md-tile installed${ticked ? " picked" : ""}`} data-tile={`asset:${asset.id}`} data-index={index} aria-label={asset.name}
        aria-describedby={copyLabel === undefined ? undefined : copyCountId}
        onClick={onPress} onContextMenu={(event) => { event.preventDefault(); onMenu(menuAt(event)); }}>
        <Cover media={cover} blur={cover ? blurRadius(cover.adult_level, tile, adult) : 0} label={asset.name} />
        <span className="md-marks">
          {!asset.verified && <span className="md-mark warn" {...named(t("models.own.unverified"))}><ShieldAlert size={14} /></span>}
          {asset.problems.length > 0 && <span className="md-mark warn" {...named(asset.problems.join("\n"))}><TriangleAlert size={14} /></span>}
        </span>
        <span className="md-cap">
          <span className="md-chips">
            <span className="md-chip" title={asset.sub_kind ?? undefined}>{t(`models.kind.${asset.kind}`)}</span>
            {base && <span className="md-chip">{base}</span>}
            {copyLabel !== undefined && <span id={copyCountId} className="md-chip">{copyLabel}</span>}
          </span>
          <b>{asset.name}</b>
          <small className="mono">{fmtBytes(asset.bytes)}</small>
        </span>
      </button>
      <button type="button" role="checkbox" aria-checked={ticked} className={`md-check${ticked ? " on" : ""}`} {...named(t("models.several.tick", { name: asset.name }))} onClick={(event) => onTick(event.shiftKey)}>
        {ticked && <Check size={14} />}
      </button>
    </div>
  );
}

/**
 * The installed files of the sites: a grid that draws only the rows near the scroll position, with the kind, the order and a rescan of the folders.
 * Several files are ticked by their boxes, with Ctrl or Shift and a click, with a frame drawn by the mouse, or all at once; the right button opens a file's menu.
 */
export default function MineGrid({ families, word, scroller, chosen: chosenSet, onReset, say, copy }: {
  families: Family[]; word: string; scroller: RefObject<HTMLDivElement | null>;
  /** The set the Create screen has: the files can be narrowed to the ones that suit it. */
  chosen: Pick<ModelCard, "name" | "family"> | undefined;
  onReset: () => void;
  /** Shows a short line at the bottom of the screen. */
  say: (words: string) => void;
  copy: (text: string) => void;
}) {
  const { t: translate } = useTranslation();
  const t = translate as typeof translate & {
    (key: "models.duplicates"): string;
    (key: "models.duplicateCopies", options: { count: number }): string;
  };
  const assets = useAssets((s) => s.assets);
  const phase = useAssets((s) => s.phase);
  const problem = useAssets((s) => s.problem);
  const scanning = useAssets((s) => s.scanning);
  const pending = useAssets((s) => s.pending);
  const kind = useAssets((s) => s.kind);
  const sort = useAssets((s) => s.sort);
  const staged = useAssets((s) => s.staged);
  const ticked = useAssets((s) => s.chosen);
  const anchor = useAssets((s) => s.anchor);
  const several = useAssets((s) => s.several);
  const sources = useModels((s) => s.sources);
  const tile = useModels((s) => s.tile);
  const adult = useModels((s) => s.adult);
  const act = useAssets.getState();
  const grid = useRef<HTMLDivElement>(null);
  const focusOn = useRef<number | null>(null);
  const drag = useRef<{ x: number; y: number; base: string[] } | null>(null);
  const dragged = useRef(false);
  const [view, setView] = useState({ width: 0, top: 0, height: 0 });
  const [frame, setFrame] = useState<Frame | null>(null);
  const [menu, setMenu] = useState<{ asset: Asset; at: MenuAt } | null>(null);
  const [duplicates, setDuplicates] = useState(false);
  useEscapeLayer(() => act.setSeveral(false), several || ticked.length > 0, false);

  const hidden = useMemo(() => new Set(staged.map((one) => one.asset.id)), [staged]);
  const fits = useAssets((s) => s.fits);
  const family = fits && chosenSet ? chosenSet.family : null;
  const copyCounts = useMemo(() => duplicates ? duplicateCopyCounts(assets, hidden) : null, [assets, hidden, duplicates]);
  const shown = useMemo(() => {
    const filtered = shownAssets(assets, kind, word, sort, hidden, family);
    return copyCounts ? filtered.filter((asset) => copyCounts.has(asset.sha256)) : filtered;
  }, [assets, kind, word, sort, hidden, family, copyCounts]);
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

  const order = useMemo(() => shown.map((asset) => asset.id), [shown]);
  const tick = (id: string, range: boolean) => act.choose(toggled(ticked, order, id, anchor, range), id);
  const press = (asset: Asset, event: ReactMouseEvent) => {
    if (dragged.current) return;
    if (several || event.ctrlKey || event.metaKey || event.shiftKey) tick(asset.id, event.shiftKey);
    else act.open(asset.id);
  };

  const onDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    const box = grid.current;
    if (event.button !== 0 || !box) return;
    if (!several && (event.target as HTMLElement).closest(".md-tilebox")) return;
    if ((event.target as HTMLElement).closest(".md-check")) return;
    const start = box.getBoundingClientRect();
    drag.current = { x: event.clientX - start.left, y: event.clientY - start.top, base: several || event.ctrlKey || event.metaKey || event.shiftKey ? ticked : [] };
    const move = (moved: MouseEvent) => {
      const from = drag.current;
      if (!from) return;
      const now = box.getBoundingClientRect();
      const drawn = { left: from.x, top: from.y, right: moved.clientX - now.left, bottom: moved.clientY - now.top };
      if (!dragged.current && Math.abs(drawn.right - drawn.left) < DRAG_MIN && Math.abs(drawn.bottom - drawn.top) < DRAG_MIN) return;
      dragged.current = true;
      setFrame(drawn);
      const touched = tilesInFrame(order.length, columns, view.width, rowHeight, GAP, drawn).map((at) => order[at]);
      act.choose([...from.base, ...touched.filter((id) => !from.base.includes(id))]);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      drag.current = null;
      setFrame(null);
      // The click that ends a frame on a tile comes right after this; it must not open or tick that tile.
      window.setTimeout(() => { dragged.current = false; }, 0);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const onKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const at = Number((event.target as HTMLElement).closest<HTMLElement>("[data-index]")?.dataset.index ?? NaN);
    if (!Number.isInteger(at)) return;
    const tile = event.target instanceof HTMLElement && event.target.matches("[data-tile]") ? event.target : null;
    const hit = pickKey(event, tile ? MINE_KEYS : MINE_KEYS.filter((id) => id !== "models-open"), MINE_LOOSE);
    if (hit === null) {
      if (tile && event.key === "Enter" && !event.ctrlKey && !event.metaKey) event.preventDefault();
      return;
    }
    if (hit.id === "models-open") {
      if (event.key !== "Enter") { event.preventDefault(); tile?.click(); }
      return;
    }
    if (hit.id === "models-select-all") {
      event.preventDefault();
      act.choose(order);
      return;
    }
    if (hit.id === "models-delete") {
      event.preventDefault();
      const all = shown.filter((asset) => ticked.includes(asset.id));
      act.askDelete(all.length > 0 ? all : [shown[at]]);
      return;
    }
    if (hit.id === "models-mark" || hit.id === "models-several") {
      event.preventDefault();
      if (hit.id === "models-mark") tick(shown[at].id, hit.extend);
      else act.setSeveral(!several);
      return;
    }
    const to = stepIndex(at, arrowOfAction(hit.id), columns, shown.length);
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

  const menuOf = (asset: Asset): MenuItem[] => {
    const example = asset.examples.find((one) => exampleRecipe(one, null) !== null);
    const words = activationWords(asset.triggers);
    const { origin } = asset;
    const isTicked = ticked.includes(asset.id);
    return [
      { id: "open", label: t("models.menu.open"), Icon: Maximize2, run: () => act.open(asset.id) },
      ...(example ? [{ id: "example", label: t("models.menu.example"), Icon: Sparkles, run: () => { sendToCreate(example, asset.family); } }] : []),
      ...(words.length > 0 ? [{ id: "triggers", label: t("models.menu.triggers"), Icon: TextCursorInput, run: () => { addToPrompt(words); say(t("models.page.addedToPrompt")); } }] : []),
      ...(asset.kind === "lora" ? [{ id: "syntax", label: t("models.menu.copySyntax"), Icon: Copy, run: () => copy(loraSyntax(asset)) }] : []),
      { id: "path", label: t("models.menu.copyPath"), Icon: FolderOpen, run: () => copy(asset.file) },
      ...(origin ? [{ id: "page", label: t("models.own.page"), Icon: FileSearch, run: () => { void useModels.getState().open({ source: origin.source, id: origin.entry }); } }] : []),
      { id: "tick", label: isTicked ? t("models.menu.unpick") : t("models.menu.select"), Icon: isTicked ? Square : SquareCheck, run: () => tick(asset.id, false) },
      { id: "delete", label: t("models.delete.ask", { size: fmtBytes(asset.bytes) }), Icon: Trash2, danger: true, run: () => act.askDelete([asset]) },
    ];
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
        {chosenSet && (
          <button type="button" className={`md-pick${fits ? " on" : ""}`} aria-pressed={fits} title={t("models.forChosenHint")} onClick={() => act.setFits(!fits)}>{t("models.forChosen", { name: chosenSet.name })}</button>
        )}
        <button type="button" className={`md-pick${duplicates ? " on" : ""}`} aria-pressed={duplicates} onClick={() => setDuplicates(!duplicates)}>{t("models.duplicates")}</button>
        <button type="button" className={`md-pick${several ? " on" : ""}`} aria-pressed={several} title={t("models.several.severalHint")} onClick={() => act.setSeveral(!several)}><CopyCheck size={14} />{t("models.several.several")}</button>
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
          <button type="button" className="md-btn" onClick={() => { act.setKind(null); act.setFits(false); setDuplicates(false); onReset(); }}>{t("models.resetFilters")}</button>
        </div>
      )}
      {shown.length > 0 && (
        <div ref={grid} className={`md-vgrid${several ? " several" : ""}`} onKeyDown={onKey} onKeyUp={(event) => { if (event.key === " ") event.preventDefault(); }} onMouseDown={onDown}>
          <div style={{ height: rows.before }} />
          <div className="md-grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {shown.slice(from, (rows.last + 1) * columns).map((asset, at) => {
              const count = copyCounts?.get(asset.sha256);
              return <AssetTile key={asset.id} asset={asset} index={from + at} families={families} tile={tile} adult={adult} ticked={ticked.includes(asset.id)}
                copyLabel={count === undefined ? undefined : t("models.duplicateCopies", { count })}
                onPress={(event) => press(asset, event)} onTick={(range) => tick(asset.id, range)} onMenu={(place) => setMenu({ asset, at: place })} />;
            })}
          </div>
          <div style={{ height: rows.after }} />
          {frame && <div className="md-frame" style={{ left: Math.min(frame.left, frame.right), top: Math.min(frame.top, frame.bottom), width: Math.abs(frame.right - frame.left), height: Math.abs(frame.bottom - frame.top) }} />}
        </div>
      )}
      {menu && <TileMenu at={menu.at} label={t("models.menu.title", { name: menu.asset.name })} items={menuOf(menu.asset)} onClose={() => setMenu(null)} />}
    </section>
  );
}
