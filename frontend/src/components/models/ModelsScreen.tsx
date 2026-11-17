import { useEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, Loader2, Search } from "lucide-react";
import { named } from "../../lib/a11y";
import { useCommands } from "../../lib/commands";
import { ASSETS_CHANGED, useChanged } from "../../lib/mcpBridge";
import { typingIn } from "../../lib/shortcuts";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { InstallConfirm } from "../create/ModelInstall";
import { useModelInstall } from "../create/useModelInstall";
import AssetPage from "./AssetPage";
import { useAssets } from "./assetsStore";
import { DeleteConfirm, UndoToasts } from "./DeleteConfirm";
import DownloadsBar from "./DownloadsBar";
import Failure from "./Failure";
import KeySheet from "./KeySheet";
import MineGrid from "./MineGrid";
import ModelPage from "./ModelPage";
import ModelTile from "./ModelTile";
import SetTiles from "./SetTiles";
import { gridTakes, KINDS, linkArrived, matchesWord, PERIODS, primaryFile, programFamilies, recognise, shownCards, siteFamilies, stepIndex, TILE_MAX, TILE_MIN, wantsKey } from "./modelsLogic";
import { MINE, useModels } from "./modelsStore";
import "./models.css";

/** A download ended, or the files changed behind the window: the sets, the installed files and the marks of the open page are read again. */
const settled = () => {
  void useCreate.getState().load();
  void useAssets.getState().load();
  void useModels.getState().reread();
};
const HIDES = ["installed", "early", "paid"] as const;
const SLIDER_STEP = 20;
const SKELETONS = 8;
const AHEAD = "600px";

function gridKey(event: ReactKeyboardEvent<HTMLDivElement>) {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const tiles = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-tile]")];
  const at = tiles.indexOf(event.target as HTMLElement);
  if (at < 0) return;
  const columns = tiles.filter((tile) => tile.offsetTop === tiles[0].offsetTop).length;
  const to = stepIndex(at, event.key, columns, tiles.length);
  if (to === null) return;
  event.preventDefault();
  tiles[to].focus();
}

export default function ModelsScreen() {
  const { t } = useTranslation();
  const sets = useCreate((s) => s.models);
  const setsError = useCreate((s) => s.loadError);
  const chosenSet = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const setFamilies = useMemo(() => programFamilies(sets), [sets]);
  const families = useMemo(() => siteFamilies(sets), [sets]);
  const install = useModelInstall(settled);
  const sources = useModels((s) => s.sources);
  const sourcesProblem = useModels((s) => s.sourcesProblem);
  const tab = useModels((s) => s.tab);
  const filters = useModels((s) => s.filters[s.tab]);
  const mineText = useModels((s) => s.mineText);
  const adult = useModels((s) => s.adult);
  const tile = useModels((s) => s.tile);
  const items = useModels((s) => s.items);
  const next = useModels((s) => s.next);
  const phase = useModels((s) => s.phase);
  const problem = useModels((s) => s.problem);
  const loadingMore = useModels((s) => s.loadingMore);
  const moreProblem = useModels((s) => s.moreProblem);
  const opened = useModels((s) => s.opened);
  const entry = useModels((s) => s.entry);
  const versionId = useModels((s) => s.version);
  const hide = useModels((s) => s.hide);
  const keysOf = useModels((s) => s.keysOf);
  const assets = useAssets((s) => s.assets);
  const openedAsset = useAssets((s) => s.opened);
  const askingDelete = useAssets((s) => s.asking);
  const starts = useAssets((s) => s.starts);
  const scanning = useAssets((s) => s.scanning);
  const act = useModels.getState();
  const source = sources.find((one) => one.id === tab);
  const keySource = sources.find((one) => one.id === keysOf);
  const assetShown = assets.find((asset) => asset.id === openedAsset);
  const search = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const active = install.status?.active;
  const refresh = useRef(install.refresh);
  useEffect(() => { refresh.current = install.refresh; });

  useEffect(() => {
    void useModels.getState().init();
    void useAssets.getState().load();
    // The keys of the grid work as soon as the screen is shown, unless a field already has the focus.
    if (!typingIn(document.activeElement)) body.current?.focus();
    const flush = () => { void useAssets.getState().flush(Infinity); };
    window.addEventListener("pagehide", flush);
    return () => { window.removeEventListener("pagehide", flush); flush(); };
  }, []);
  useChanged(ASSETS_CHANGED, settled);
  // A failed read is already shown by the hook that owns the status.
  useEffect(() => { if (starts > 0) refresh.current().catch(() => undefined); }, [starts]);

  const setStatusKeys = useStore((s) => s.setStatusKeys);
  useEffect(() => {
    setStatusKeys([
      { keys: "/", label: t("models.keysLine.search") },
      { keys: "← → ↑ ↓", label: t("models.keysLine.move") },
      { keys: "Enter", label: t("models.keysLine.open") },
      ...(tab === MINE ? [{ keys: "Del", label: t("models.keysLine.delete") }] : []),
      { keys: "Esc", label: t("models.keysLine.close") },
    ]);
    return () => setStatusKeys(null);
  }, [setStatusKeys, t, tab]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || typingIn(event.target)) return;
      const now = useModels.getState();
      if (now.opened || now.keysOf || useAssets.getState().opened || document.querySelector('.md-dialog, [aria-modal="true"]')) return;
      if (event.key === "/" || event.code === "Slash") {
        event.preventDefault();
        search.current?.focus();
        search.current?.select();
        return;
      }
      const first = body.current?.querySelector<HTMLElement>("[data-tile]");
      if (!first || !gridTakes(event.key, document.activeElement, screen.current, body.current)) return;
      event.preventDefault();
      first.focus();
      if (event.key === "Enter") first.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const mark = sentinel.current;
    if (!mark) return;
    const watch = new IntersectionObserver((seen) => {
      if (seen.some((one) => one.isIntersecting)) void useModels.getState().more();
    }, { root: body.current, rootMargin: AHEAD });
    watch.observe(mark);
    return () => watch.disconnect();
  }, [tab, phase, items.length]);

  const text = source ? filters?.text ?? "" : mineText;
  const openFound = (typed: string): boolean => {
    const found = recognise(typed);
    if (found.kind !== "entry") return false;
    void act.open({ source: found.source, id: found.id });
    return true;
  };
  // A click with the mouse on a tab leaves the focus to the grid, so the arrows and Enter work at once; a tab chosen from the keyboard keeps it.
  const toTab = (id: string, byMouse: boolean) => {
    act.setTab(id);
    if (byMouse) body.current?.focus();
  };
  const shownSets = mineText.trim() ? sets.filter((card) => matchesWord(card.name, mineText)) : sets;
  const shownItems = useMemo(() => shownCards(items, hide), [items, hide]);
  const chosenFamily = chosenSet && families.some((family) => family.id === chosenSet.family) ? chosenSet.family : null;
  const onlyChosen = !!chosenFamily && !!filters && filters.families.length === 1 && filters.families[0] === chosenFamily;
  const version = entry?.versions.find((one) => one.id === versionId);
  const fileToGet = opened && version ? primaryFile(version.files.filter((file) => !file.installed)) : null;

  const group = t("palette.groups.models");
  useCommands("models", [
    { id: "models-mine", label: t("models.command.tab", { name: t("models.mine") }), group, run: () => act.setTab(MINE) },
    ...sources.map((one) => ({ id: `models-tab-${one.id}`, label: t("models.command.tab", { name: one.name }), group, run: () => act.setTab(one.id) })),
    ...sources.filter(wantsKey).map((one) => ({ id: `models-key-${one.id}`, label: t("models.keys.open", { site: one.name }), group, run: () => act.setKeysOf(one.id) })),
    { id: "models-search", label: t("models.search"), group, run: () => { search.current?.focus(); search.current?.select(); } },
    { id: "models-rescan", label: t("models.own.rescan"), group, disabled: scanning, run: () => { act.setTab(MINE); void useAssets.getState().rescan(); } },
    { id: "models-adult", label: t("models.adultHint"), group, run: () => act.setAdult(!useModels.getState().adult) },
    { id: "models-download", label: t("models.command.download"), group, disabled: !fileToGet, run: () => { if (fileToGet) act.setInstalling(fileToGet.name); } },
    { id: "models-delete", label: t("models.command.delete"), group, disabled: !assetShown, run: () => { if (assetShown) useAssets.getState().askDelete(assetShown); } },
    { id: "models-pause", label: t("models.command.pause"), group, disabled: active?.status !== "downloading", run: install.pause },
    { id: "models-resume", label: t("models.command.resume"), group, disabled: !active || active.status === "downloading" || active.status === "completed", run: () => { if (active) void install.start(active.ids); } },
  ]);

  return (
    <div ref={screen} className="md-screen" style={{ "--md-tile": `${tile}px` } as CSSProperties}>
      <InstallConfirm install={install} />
      <header className="md-head">
        <div className="md-row">
          <span className="md-kick">{t("models.title")}</span>
          <div className="md-seg" role="tablist" aria-label={t("models.sources")}>
            <button type="button" role="tab" aria-selected={tab === MINE} className={tab === MINE ? "on" : ""} onClick={(event) => toTab(MINE, event.detail > 0)}>{t("models.mine")}</button>
            {sources.map((one) => (
              <span key={one.id} className="md-tab">
                <button type="button" role="tab" aria-selected={tab === one.id} className={tab === one.id ? "on" : ""} onClick={(event) => toTab(one.id, event.detail > 0)}>{one.name}</button>
                {wantsKey(one) && (
                  <button type="button" className={`md-keymark${one.key_set ? " set" : ""}`} {...named(t("models.keys.open", { site: one.name }))} onClick={() => act.setKeysOf(one.id)}>
                    <KeyRound size={13} />
                  </button>
                )}
              </span>
            ))}
          </div>
          <label className="md-search" title={t("models.searchHint")}>
            <Search size={16} />
            <input ref={search} type="search" value={text} placeholder={t("models.search")} aria-label={t("models.search")} spellCheck={false}
              onChange={(event) => {
                // A whole address put into the field opens its model; the field keeps what it held.
                if (linkArrived(text, event.target.value) && openFound(event.target.value)) return;
                act.setText(event.target.value);
              }}
              onPaste={(event) => { if (openFound(event.clipboardData.getData("text"))) event.preventDefault(); }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                if (openFound(text)) act.setText("");
                else if (source) void act.search();
              }} />
            <kbd className="mono">/</kbd>
          </label>
          <span className="md-grow" />
          <input type="range" className="md-slider" min={TILE_MIN} max={TILE_MAX} step={SLIDER_STEP} value={tile} {...named(t("models.tileSize"))}
            onChange={(event) => act.setTile(Number(event.target.value))} />
        </div>
        {source && filters && (
          <div className="md-row md-filters">
            <div className="md-seg" role="group" aria-label={t("models.kindFilter")}>
              {KINDS.map((kind) => (
                <button key={kind ?? "all"} type="button" aria-pressed={filters.kind === kind} className={filters.kind === kind ? "on" : ""} onClick={() => act.setFilters({ kind })}>
                  {t(`models.kinds.${kind ?? "all"}`)}
                </button>
              ))}
            </div>
            <div className="md-bases" role="group" aria-label={t("models.base")}>
              {chosenFamily && chosenSet && (
                <button type="button" className={`md-pick${onlyChosen ? " on" : ""}`} aria-pressed={onlyChosen} title={t("models.forChosenHint")} onClick={() => (onlyChosen ? act.anyBase() : act.onlyBase(chosenFamily))}>
                  {t("models.forChosen", { name: chosenSet.name })}
                </button>
              )}
              <button type="button" className={`md-pick${filters.families.length === 0 ? " on" : ""}`} aria-pressed={filters.families.length === 0} onClick={act.anyBase}>{t("models.anyBase")}</button>
              {families.map((family) => {
                const on = filters.families.includes(family.id);
                return <button key={family.id} type="button" className={`md-pick${on ? " on" : ""}`} aria-pressed={on} onClick={() => act.toggleFamily(family.id)}>{family.name}</button>;
              })}
            </div>
            <span className="md-grow" />
            <div className="md-bases" role="group" aria-label={t("models.hide.label")}>
              {HIDES.map((what) => (
                <button key={what} type="button" className={`md-pick${hide[what] ? " on" : ""}`} aria-pressed={hide[what]} onClick={() => act.setHide({ [what]: !hide[what] })}>{t(`models.hide.${what}`)}</button>
              ))}
            </div>
            <select className="md-select" value={filters.sort} aria-label={t("models.sortLabel")} onChange={(event) => { const sort = source.sorts.find((one) => one === event.target.value); if (sort) act.setFilters({ sort }); }}>
              {source.sorts.map((sort) => <option key={sort} value={sort}>{t(`models.sort.${sort}`)}</option>)}
            </select>
            {source.periods && (
              <select className="md-select" value={filters.period} aria-label={t("models.periodLabel")} onChange={(event) => { const period = PERIODS.find((one) => one === event.target.value); if (period) act.setFilters({ period }); }}>
                {PERIODS.map((period) => <option key={period} value={period}>{t(`models.period.${period}`)}</option>)}
              </select>
            )}
            <button type="button" className={`md-adult${adult ? " on" : ""}`} role="switch" aria-checked={adult} title={t("models.adultHint")} aria-label={t("models.adultHint")} onClick={() => act.setAdult(!adult)}>
              <span className="md-tg" /><span className="mono">18+</span>
            </button>
          </div>
        )}
      </header>

      <div ref={body} className="md-body" tabIndex={-1}>
        {sourcesProblem && <Failure row view={sourcesProblem} onRetry={() => { void act.loadSources(); }} />}
        {!source && (
          <>
            {setsError && <p className="md-note bad" role="alert">{setsError}</p>}
            {install.error && <p className="md-note bad" role="alert">{install.error}</p>}
            {sets.length > 0 && <span className="md-kick">{t("models.own.sets")}</span>}
            {shownSets.length > 0 && <div className="md-grid" onKeyDown={gridKey}><SetTiles sets={shownSets} families={setFamilies} install={install} /></div>}
            {sets.length > 0 && shownSets.length === 0 && <p className="md-quiet">{t("models.mineNoMatch")}</p>}
            <MineGrid families={setFamilies} word={mineText} scroller={body} chosen={chosenSet} onReset={() => act.setText("")} />
          </>
        )}
        {source && phase === "failed" && problem && <Failure view={problem} onRetry={() => { void act.search(); }} />}
        {source && phase === "loading" && (
          <div className="md-grid" role="status" aria-label={t("models.loading")}>
            {Array.from({ length: SKELETONS }, (_, at) => <span key={at} className="md-skel" />)}
          </div>
        )}
        {source && phase === "ready" && shownItems.length === 0 && (
          <div className="md-empty">
            <div className="md-empty-title">{text.trim() ? t("models.nothingFor", { word: text.trim() }) : t("models.empty.title")}</div>
            <div>{t("models.empty.hint")}</div>
            <button type="button" className="md-btn" onClick={() => { act.setText(""); act.setHide({ installed: false, early: false, paid: false }); act.setFilters({ kind: null }); act.anyBase(); }}>{t("models.resetFilters")}</button>
          </div>
        )}
        {source && items.length > 0 && (
          <>
            <div className="md-grid" onKeyDown={gridKey}>
              {shownItems.map((card) => (
                <ModelTile key={`${card.source}:${card.id}`} card={card} families={families} tile={tile} adult={adult} onOpen={() => { void act.open({ source: card.source, id: card.id }); }} />
              ))}
            </div>
            {moreProblem && <Failure row view={moreProblem} onRetry={() => { void act.retryMore(); }} />}
            {loadingMore && <div className="md-rowline" role="status"><Loader2 size={16} className="animate-spin" />{t("models.loadingMore")}</div>}
            {!next && shownItems.length > 0 && <div className="md-rowline end">{t("models.end")}</div>}
            <div ref={sentinel} className="md-sentinel" />
          </>
        )}
      </div>

      <DownloadsBar install={install} />
      <UndoToasts />
      {opened && <ModelPage families={families} install={install} />}
      {assetShown && <AssetPage key={assetShown.id} asset={assetShown} families={setFamilies} />}
      {askingDelete && <DeleteConfirm key={askingDelete.id} asset={askingDelete} />}
      {keySource && <KeySheet key={keySource.id} source={keySource} />}
    </div>
  );
}
