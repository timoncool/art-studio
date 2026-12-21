import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Bell, BellOff, CircleX, ExternalLink, Eye, EyeOff, FolderOpen, Link, ListPlus, Loader2, Maximize2, Search, Square, SquareCheck, Star, StarOff } from "lucide-react";
import { named } from "../../lib/a11y";
import type { Card } from "../../lib/catalog";
import { useCommands } from "../../lib/commands";
import { ASSETS_CHANGED, useChanged } from "../../lib/mcpBridge";
import { arrowOf, heard, keyLabel, MODELS_ARROWS, useKeymap } from "../../lib/keyStore";
import { typingIn } from "../../lib/shortcuts";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { isNotInstalled } from "../create/modelDownload";
import { InstallConfirm } from "../create/ModelInstall";
import { useModelInstall } from "../create/useModelInstall";
import AssetPage from "./AssetPage";
import { useAssets, useOwned } from "./assetsStore";
import { DeleteConfirm } from "./DeleteConfirm";
import { notify } from "../../lib/notices";
import { useFamilies } from "./familiesStore";
import { useFamilyCommands } from "./familyCommands";
import FamilyBlock from "./FamilyBlock";
import { ConsentDialog, InstallTrouble } from "./FamilyBits";
import Failure from "./Failure";
import { AuthorsMenu, BasesMenu, FiltersMenu, PresetsMenu } from "./FilterMenus";
import { SourceKeyBar } from "./KeySheet";
import LinksSheet from "./LinksSheet";
import MineGrid from "./MineGrid";
import ModelPage from "./ModelPage";
import ModelTile from "./ModelTile";
import SelectionBar, { MineBar } from "./SelectionBar";
import SetTiles from "./SetTiles";
import TileMenu, { type MenuItem } from "./TileMenu";
import { authorKey, cardAsset, favouriteCards, gridTakes, ignoredModel, ignoredOf, KINDS, linkArrived, matchesWord, modelSiteUrl, offeredFamilies, PERIODS, primaryFile, programFamilies, civitaiLinkOptions, recognise, shownCards, shownJob, siteFamilies, stepIndex, TILE_MAX, TILE_MIN, wantsKey, type MenuAt } from "./modelsLogic";
import { MINE, RECOMMENDED, useModels } from "./modelsStore";
import { usePicks } from "./picksStore";
import "./models.css";

/** A download ended, or the files changed behind the window: the sets, the installed files and the marks of the open page are read again. */
const settled = () => {
  void useCreate.getState().load();
  void useAssets.getState().load();
  void useModels.getState().reread();
  void useFamilies.getState().load();
};
const SLIDER_STEP = 20;
const SKELETONS = 8;
const AHEAD = "600px";

function sourceTabKey(event: ReactKeyboardEvent<HTMLDivElement>) {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]'));
  const current = tabs.findIndex((button) => button === event.target);
  if (current < 0) return;
  let next: number;
  switch (event.key) {
    case "ArrowLeft":
    case "ArrowUp": next = (current + tabs.length - 1) % tabs.length; break;
    case "ArrowRight":
    case "ArrowDown": next = (current + 1) % tabs.length; break;
    case "Home": next = 0; break;
    case "End": next = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  tabs[next].focus();
}

function gridKey(event: ReactKeyboardEvent<HTMLDivElement>) {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const tiles = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-tile]")];
  const at = tiles.indexOf(event.target as HTMLElement);
  if (at < 0) return;
  const firstRow = tiles[0].getBoundingClientRect().top;
  const columns = tiles.filter((tile) => tile.getBoundingClientRect().top === firstRow).length;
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
  const assets = useAssets((s) => s.assets);
  const openedAsset = useAssets((s) => s.opened);
  const askingDelete = useAssets((s) => s.asking);
  const starts = useAssets((s) => s.starts);
  const scanning = useAssets((s) => s.scanning);
  const act = useModels.getState();
  const source = sources.find((one) => one.id === tab);
  const assetShown = assets.find((asset) => asset.id === openedAsset);
  const search = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const owned = useOwned();
  const aside = useAssets((s) => s.aside);
  const refused = useAssets((s) => s.waiting.filter((one) => one.problem).length);
  const hiddenBases = useModels((s) => s.hiddenBases);
  const picks = usePicks((s) => s.picks);
  const chosenAssets = useAssets((s) => s.chosen);
  const tabPresets = useModels((s) => s.presets[s.tab]);
  const banned = useModels((s) => s.banned);
  const favourites = useModels((s) => s.favourites);
  const favouritesOnly = useModels((s) => s.favouritesOnly);
  const ignored = useModels((s) => s.ignored);
  const finished = useAssets((s) => s.finished.length);
  const ticked = assets.filter((asset) => chosenAssets.includes(asset.id));
  const job = shownJob(install.status?.active, aside);
  const free = install.status ? install.status.freeBytes : null;
  const [linking, setLinking] = useState(false);
  const [menu, setMenu] = useState<{ card: Card; at: MenuAt } | null>(null);
  const { reload } = install;

  useEffect(() => {
    void useModels.getState().init();
    void useAssets.getState().load();
    if (!typingIn(document.activeElement)) body.current?.focus();
  }, []);
  useChanged(ASSETS_CHANGED, settled);
  useEffect(() => { if (starts > 0) reload(); }, [starts, reload]);
  const { status } = install;
  useEffect(() => { if (status) useAssets.getState().seen(status.active); }, [status]);

  const say = notify;
  const copy = (text: string) => {
    navigator.clipboard.writeText(text).then(
      () => say(t("models.copied")),
      (problem: unknown) => say(t("models.copyFailed", { why: problem instanceof Error ? problem.message : String(problem) })),
    );
  };

  const setStatusKeys = useStore((s) => s.setStatusKeys);
  const { overrides } = useKeymap();
  useEffect(() => {
    setStatusKeys([
      { keys: keyLabel("models-search"), label: t("models.keysLine.search") },
      ...(tab === RECOMMENDED ? [] : [
        { keys: ["models-left", "models-right", "models-up", "models-down"].map(keyLabel).join(" "), label: t("models.keysLine.move") },
        { keys: keyLabel("models-open"), label: t("models.keysLine.open") },
        { keys: keyLabel("models-mark"), label: t("models.selectKey") },
      ]),
      ...(tab === MINE || tab === RECOMMENDED ? [] : [{ keys: keyLabel("models-download"), label: t("models.batch.pickDownload") }]),
      ...(tab === MINE ? [{ keys: keyLabel("models-delete"), label: t("models.keysLine.delete") }] : []),
      { keys: "Esc", label: t("models.keysLine.close") },
    ]);
    return () => setStatusKeys(null);
  }, [setStatusKeys, t, tab, overrides]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || typingIn(event.target)) return;
      const now = useModels.getState();
      if (now.opened || now.keysOf || useAssets.getState().opened || document.querySelector('.md-dialog, .md-menu, [aria-modal="true"]')) return;
      if (heard(event, "models-search")) {
        if (!search.current) return;
        event.preventDefault();
        search.current.focus();
        search.current.select();
        return;
      }
      const taken = arrowOf(event, MODELS_ARROWS, heard) ?? (heard(event, "models-open") ? "Enter" : null);
      const first = body.current?.querySelector<HTMLElement>("[data-tile]");
      if (!taken || !first || !gridTakes(taken, document.activeElement, screen.current, body.current)) return;
      event.preventDefault();
      first.focus();
      if (taken === "Enter") first.click();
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
  }, [tab, phase, items.length, favouritesOnly]);

  const [catalogueQuery, setCatalogueQuery] = useState("");
  const text = tab === RECOMMENDED ? catalogueQuery : tab === MINE ? mineText : filters?.text ?? "";
  const openFound = (typed: string): boolean => {
    const found = recognise(typed, source?.id);
    if (found.kind !== "entry") return false;
    void act.open({ source: found.source, id: found.id, ...civitaiLinkOptions(typed) });
    return true;
  };
  const toTab = (id: string, byMouse: boolean) => {
    act.setTab(id);
    if (byMouse) body.current?.focus();
  };
  const installedSets = useMemo(() => sets.filter((card) => !isNotInstalled(card)), [sets]);
  const shownSets = mineText.trim() ? installedSets.filter((card) => matchesWord(card.name, mineText)) : installedSets;
  const kind = filters ? filters.kind : null;
  const shownItems = useMemo(
    () => (favouritesOnly && source ? favouriteCards(favourites, source.id, { text, kind }) : shownCards(items, hide, owned, banned)),
    [favouritesOnly, source, favourites, text, kind, items, hide, owned, banned],
  );
  const searched = !!source && !favouritesOnly;
  const openCard = entry ?? items.find((card) => opened && card.source === opened.source && card.id === opened.id) ?? null;
  const isFavourite = (card: Pick<Card, "source" | "id">) => favourites.some((one) => one.source === card.source && one.id === card.id);
  const isBanned = (card: Pick<Card, "source" | "author">) => !!card.author && banned.includes(authorKey(card.source, card.author));
  const offered = useMemo(() => offeredFamilies(families, hiddenBases), [families, hiddenBases]);
  const chosenFamily = chosenSet && offered.some((family) => family.id === chosenSet.family) ? chosenSet.family : null;
  const chosenByName = !!chosenFamily && source?.name_only_families?.includes(chosenFamily);
  const onlyChosen = !!chosenFamily && !!filters && filters.families.length === 1 && filters.families[0] === chosenFamily;
  const version = entry?.versions.find((one) => one.id === versionId);
  const fileToGet = opened && version ? primaryFile(version.files.filter((file) => !file.installed)) : null;

  const group = t("palette.groups.models");
  const familyCommands = useFamilyCommands(group, () => act.setTab(MINE));
  useCommands("models", [
    { id: "models-mine", label: t("models.command.tab", { name: t("models.mine") }), group, run: () => act.setTab(MINE) },
    { id: "models-recommended", label: t("models.command.tab", { name: t("models.baseCatalog.title") }), group, run: () => act.setTab(RECOMMENDED) },
    ...sources.map((one) => ({ id: `models-tab-${one.id}`, label: t("models.command.tab", { name: one.name }), group, run: () => act.setTab(one.id) })),
    ...sources.filter(wantsKey).map((one) => ({ id: `models-key-${one.id}`, label: t("models.keys.open", { site: one.name }), group, run: () => act.setKeysOf(one.id) })),
    ...familyCommands,
    { id: "models-search", label: t("models.search"), group, run: () => { search.current?.focus(); search.current?.select(); } },
    { id: "models-rescan", label: t("models.own.rescan"), group, disabled: scanning, run: () => { act.setTab(MINE); void useAssets.getState().rescan(); } },
    { id: "models-adult", label: t("models.adultHint"), group, run: () => act.setAdult(!useModels.getState().adult) },
    { id: "models-download", label: t("models.command.download"), group, disabled: !fileToGet, run: () => { if (fileToGet) act.setInstalling(fileToGet.name); } },
    { id: "models-delete", label: t("models.command.delete"), group, disabled: !assetShown, run: () => { if (assetShown) useAssets.getState().askDelete([assetShown]); } },
    { id: "models-pause", label: t("models.command.pause"), group, disabled: job?.status !== "downloading", run: () => { if (job) install.pause(job.id); } },
    { id: "models-resume", label: t("models.command.resume"), group, disabled: !job || job.status === "downloading", run: () => { if (job) void install.start(job.ids); } },
    { id: "models-retry-failed", label: t("models.batch.retryFailed"), group, disabled: refused === 0, run: () => useAssets.getState().retryFailed() },
    { id: "models-links", label: t("models.links.title"), group, run: () => setLinking(true) },
    { id: "models-pick-open", label: t("models.batch.pickOpen"), group, disabled: !opened || !entry, run: () => { if (entry) usePicks.getState().toggle(entry); } },
    { id: "models-pick-download", label: t("models.batch.pickDownload"), group, disabled: !picks.some((one) => one.picked.state === "ready"), run: () => usePicks.getState().download() },
    { id: "models-pick-clear", label: t("models.pick.clear"), group, disabled: picks.length === 0, run: () => usePicks.getState().clear() },
    { id: "models-several", label: t("models.batch.several"), group, run: () => { act.setTab(MINE); useAssets.getState().setSeveral(!useAssets.getState().several); } },
    { id: "models-select-all", label: t("models.batch.selectAll"), group, disabled: assets.length === 0, run: () => { act.setTab(MINE); useAssets.getState().choose(assets.map((asset) => asset.id), null); } },
    { id: "models-delete-ticked", label: t("models.several.deleteChosen"), group, disabled: ticked.length === 0, run: () => useAssets.getState().askDelete(ticked) },
    { id: "models-clear-finished", label: t("models.done.clearCommand"), group, disabled: finished === 0, run: () => useAssets.getState().clearFinished() },
    { id: "models-favourites-only", label: t("models.fav.command"), group, run: () => act.setFavouritesOnly(!useModels.getState().favouritesOnly) },
    { id: "models-favourite-open", label: t("models.fav.openCommand"), group, disabled: !openCard, run: () => { if (openCard) act.setFavourite(openCard, !isFavourite(openCard)); } },
    { id: "models-author-open", label: t("models.authors.openCommand"), group, disabled: !openCard?.author, run: () => { if (openCard?.author) act.setBanned(openCard.source, openCard.author, !isBanned(openCard)); } },
    { id: "models-ignore-open", label: t("models.ignore.openCommand"), group, disabled: !openCard, run: () => { if (openCard) act.setIgnored(ignoredModel(openCard), !ignored.includes(ignoredModel(openCard))); } },
    ...(source && tabPresets ? tabPresets.map((preset) => ({ id: `models-preset-${preset.name}`, label: t("models.batch.preset", { name: preset.name }), group, run: () => act.applyPreset(preset.name) })) : []),
  ]);

  const menuOf = (card: Card): MenuItem[] => {
    const asset = cardAsset(card, owned);
    const picked = picks.some((one) => one.key === `${card.source}:${card.id}`);
    return [
      { id: "open", label: t("models.menu.open"), Icon: Maximize2, run: () => { void act.open({ source: card.source, id: card.id }); } },
      { id: "pick", label: picked ? t("models.menu.unpick") : t("models.menu.pick"), Icon: picked ? Square : SquareCheck, run: () => usePicks.getState().toggle(card) },
      ...(asset ? [{ id: "mine", label: t("models.own.show"), Icon: FolderOpen, run: () => { act.setTab(MINE); useAssets.getState().open(asset); } }] : []),
      { id: "site", label: t("models.openSite"), Icon: ExternalLink, run: () => { window.open(modelSiteUrl(card, useModels.getState().adult), "_blank", "noopener,noreferrer"); } },
      { id: "link", label: t("models.menu.copyLink"), Icon: Link, run: () => copy(modelSiteUrl(card, useModels.getState().adult)) },
      { id: "favourite", label: isFavourite(card) ? t("models.fav.remove") : t("models.fav.add"), Icon: isFavourite(card) ? StarOff : Star, run: () => act.setFavourite(card, !isFavourite(card)) },
      ...(asset ? [{
        id: "ignore", label: ignored.includes(ignoredModel(card)) ? t("models.ignore.modelStop") : t("models.ignore.model"), Icon: ignored.includes(ignoredModel(card)) ? Bell : BellOff,
        run: () => act.setIgnored(ignoredModel(card), !ignored.includes(ignoredModel(card))),
      }] : []),
      ...(card.author ? [{
        id: "author", label: isBanned(card) ? t("models.authors.show", { author: card.author }) : t("models.authors.hide", { author: card.author }), Icon: isBanned(card) ? Eye : EyeOff,
        run: () => act.setBanned(card.source, card.author ?? "", !isBanned(card)),
      }] : []),
    ];
  };

  return (
    <div ref={screen} className="md-screen" style={{ "--md-tile": `${tile}px` } as CSSProperties}>
      <InstallConfirm install={install} />
      <header className="md-head">
        <div className="md-row">
          <span className="md-kick">{t("models.title")}</span>
          <div className="md-seg md-source-tabs" role="tablist" aria-label={t("models.sources")} onKeyDown={sourceTabKey}>
            <button type="button" role="tab" id={`md-source-${RECOMMENDED}`} aria-controls="md-source-panel" tabIndex={tab === RECOMMENDED ? 0 : -1} aria-selected={tab === RECOMMENDED} className={tab === RECOMMENDED ? "on" : ""} onClick={(event) => toTab(RECOMMENDED, event.detail > 0)}>{t("models.baseCatalog.title")}</button>
            <button type="button" role="tab" id={`md-source-${MINE}`} aria-controls="md-source-panel" tabIndex={tab === MINE ? 0 : -1} aria-selected={tab === MINE} className={tab === MINE ? "on" : ""} onClick={(event) => toTab(MINE, event.detail > 0)}>{t("models.mine")}</button>
            {sources.map((one) => (
              <button key={one.id} type="button" role="tab" id={`md-source-${one.id}`} aria-controls="md-source-panel" tabIndex={tab === one.id ? 0 : -1} aria-selected={tab === one.id} className={tab === one.id ? "on" : ""} onClick={(event) => toTab(one.id, event.detail > 0)}>
                {one.name}
              </button>
            ))}
          </div>
          <label className="md-search" title={t(tab === RECOMMENDED ? "models.search" : "models.searchHint")}>
            <Search size={16} />
            <input ref={search} type="search" value={text} placeholder={t("models.search")} aria-label={t("models.search")} spellCheck={false}
              onChange={(event) => {
                if (tab === RECOMMENDED) return setCatalogueQuery(event.target.value);
                if (linkArrived(text, event.target.value) && openFound(event.target.value)) return;
                act.setText(event.target.value);
              }}
              onPaste={(event) => { if (tab !== RECOMMENDED && openFound(event.clipboardData.getData("text"))) event.preventDefault(); }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || tab === RECOMMENDED) return;
                if (openFound(text)) act.setText("");
                else if (source) void act.search();
              }} />
            <kbd className="mono">{keyLabel("models-search")}</kbd>
          </label>
          <button type="button" className="md-btn" title={t("models.links.hint")} onClick={() => setLinking(true)}><ListPlus size={14} />{t("models.links.open")}</button>
          <span className="md-grow" />
          {tab !== RECOMMENDED && <input type="range" className="md-slider" min={TILE_MIN} max={TILE_MAX} step={SLIDER_STEP} value={tile} {...named(t("models.tileSize"))}
            onChange={(event) => act.setTile(Number(event.target.value))} />}
        </div>
        {source && filters && (
          <div className="md-row md-filters">
            {source.kind_filter?.length !== 0 && <div className="md-seg" role="group" aria-label={t("models.kindFilter")}>
              {KINDS.filter((kind) => !kind || !source.kind_filter || source.kind_filter.includes(kind)).map((kind) => (
                <button key={kind ?? "all"} type="button" aria-pressed={filters.kind === kind} className={filters.kind === kind ? "on" : ""} onClick={() => act.setFilters({ kind })}>
                  {t(`models.kinds.${kind ?? "all"}`)}
                </button>
              ))}
            </div>}
            {source.family_filter !== false && (
              <div className="md-bases" role="group" aria-label={t("models.base")}>
                {families.length > 0 && <BasesMenu families={families} />}
                {source.id === "hf" && !families.some(family => family.id === "ideogram4-6") && (
                  <button type="button" className="md-pick aria-pressed:border-[var(--color-accent)]!"
                    aria-pressed={filters.families.includes("ideogram4-6")}
                    onClick={() => act.toggleFamily("ideogram4-6")}>{t("studioTools.ideogramPreview")}</button>
                )}
                {chosenFamily && chosenSet && (
                  <button type="button" className={`md-pick${onlyChosen ? " on" : ""}`} aria-pressed={onlyChosen} title={t(chosenByName ? "models.byNameHint" : "models.forChosenHint")} onClick={() => (onlyChosen ? act.anyBase() : act.onlyBase(chosenFamily))}>
                    {t(chosenByName ? "models.byName" : "models.forChosen", { name: chosenSet.name })}
                  </button>
                )}
                {filters.families.length > 0 && offered.filter((family) => !(onlyChosen && family.id === chosenFamily) && filters.families.includes(family.id)).map((family) => (
                  <button key={family.id} type="button" className="md-pick on" aria-pressed={true} onClick={() => act.toggleFamily(family.id)}>{source.name_only_families?.includes(family.id) ? t("models.byName", { name: family.name }) : family.name}</button>
                ))}
              </div>
            )}
            <FiltersMenu source={source.id} />
            <PresetsMenu source={source.id} />
            {banned.some((one) => one.startsWith(`${source.id}:`)) && <AuthorsMenu source={source.id} />}
            <select className="md-select" value={filters.sort} aria-label={t("models.sortLabel")} onChange={(event) => { const sort = source.sorts.find((one) => one === event.target.value); if (sort) act.setFilters({ sort }); }}>
              {source.sorts.map((sort) => <option key={sort} value={sort}>{t(`models.sort.${sort}`)}</option>)}
            </select>
            {source.periods && (
              <select className="md-select" value={filters.period} aria-label={t("models.periodLabel")} onChange={(event) => { const period = PERIODS.find((one) => one === event.target.value); if (period) act.setFilters({ period }); }}>
                {PERIODS.map((period) => <option key={period} value={period}>{t(`models.period.${period}`)}</option>)}
              </select>
            )}
            <button type="button" className={`md-adult${adult ? " on" : ""}`} role="switch" aria-checked={adult} title={t("models.adultHint")} aria-label={t("models.adultHint")} onClick={() => act.setAdult(!adult)}>
              <span className="md-tg" /><span className="mono">{source.id === "civitai" ? t("models.redMode") : "18+"}</span>
            </button>
            {source.id === "civitai" && adult && (
              <a className="md-btn" href="https://civitai.red/images" target="_blank" rel="noreferrer">
                {t("models.redGallery")} <ExternalLink size={14} />
              </a>
            )}
          </div>
        )}
      </header>

      <div ref={body} className="md-body" id="md-source-panel" role="tabpanel" aria-labelledby={`md-source-${tab}`} tabIndex={0}>
        {sourcesProblem && <Failure row view={sourcesProblem} onRetry={() => { void act.loadSources(); }} />}
        <ConsentDialog onStarted={reload} />
        <InstallTrouble />
        {tab === RECOMMENDED && <FamilyBlock tools={{ install, changed: settled }} query={catalogueQuery} />}
        {tab === MINE && (
          <>
            {setsError && <p className="md-note md-status-text" role="alert"><CircleX size={14} className="tone-bad" aria-hidden="true" />{setsError}</p>}
            {shownSets.length > 0 && (
              <>
                <span className="md-kick">{t("models.own.sets")}</span>
                <div className="md-grid" onKeyDown={gridKey}><SetTiles sets={shownSets} families={setFamilies} install={install} /></div>
              </>
            )}
            {installedSets.length === 0 && assets.length === 0 && !scanning && (
              <div className="md-empty">
                <div className="md-empty-title">{t("models.own.emptyTitle")}</div>
                <div>{t("models.own.emptyHint")}</div>
                <div className="md-acts">
                  <button type="button" className="md-btn main" onClick={() => toTab(RECOMMENDED, true)}>{t("models.own.browseRecommended")}</button>
                  {sources.find((one) => one.id === "civitai") && (
                    <button type="button" className="md-btn" onClick={() => toTab("civitai", true)}>{sources.find((one) => one.id === "civitai")!.name}</button>
                  )}
                </div>
              </div>
            )}
            {(installedSets.length > 0 || assets.length > 0 || scanning) && (
              <MineGrid families={setFamilies} word={mineText} scroller={body} chosen={chosenSet} onReset={() => act.setText("")} say={say} copy={copy} />
            )}
          </>
        )}
        {source && wantsKey(source) && <SourceKeyBar source={source} />}
        {searched && phase === "failed" && problem && <Failure view={problem} onRetry={() => { void act.search(); }} />}
        {searched && phase === "loading" && (
          <div className="md-grid" role="status" aria-label={t("models.loading")}>
            {Array.from({ length: SKELETONS }, (_, at) => <span key={at} className="md-skel" />)}
          </div>
        )}
        {searched && phase === "ready" && shownItems.length === 0 && !next && (
          <div className="md-empty">
            <div className="md-empty-title">{text.trim() ? t("models.nothingFor", { word: text.trim() }) : t("models.empty.title")}</div>
            <div>{t("models.empty.hint")}</div>
            <button type="button" className="md-btn" onClick={() => { act.setText(""); act.setHide({ installed: false, early: false, paid: false }); act.setFilters({ kind: null }); act.anyBase(); }}>{t("models.resetFilters")}</button>
          </div>
        )}
        {source && favouritesOnly && shownItems.length === 0 && (
          <div className="md-empty">
            <div className="md-empty-title">{text.trim() ? t("models.nothingFor", { word: text.trim() }) : t("models.fav.none", { site: source.name })}</div>
            <div>{t("models.fav.noneHint")}</div>
            <button type="button" className="md-btn" onClick={() => act.setFavouritesOnly(false)}>{t("models.fav.all")}</button>
          </div>
        )}
        {source && (favouritesOnly ? shownItems.length > 0 : items.length > 0) && (
          <>
            <div className="md-grid" onKeyDown={gridKey}>
              {shownItems.map((card) => (
                <ModelTile key={`${card.source}:${card.id}`} card={card} families={families} tile={tile} adult={adult} owned={owned} ignored={ignoredOf(ignored, card)} favourite={isFavourite(card)}
                  onOpen={() => { void act.open({ source: card.source, id: card.id }); }} onMenu={(at) => setMenu({ card, at })} />
              ))}
            </div>
            {searched && moreProblem && <Failure row view={moreProblem} onRetry={() => { void act.retryMore(); }} />}
            {searched && loadingMore && <div className="md-rowline" role="status"><Loader2 size={16} className="animate-spin" />{t("models.loadingMore")}</div>}
            {searched && !next && shownItems.length > 0 && <div className="md-rowline end">{t("models.end")}</div>}
          </>
        )}
        {searched && phase === "ready" && <div ref={sentinel} className="md-sentinel" />}
      </div>

      <SelectionBar free={free} />
      {tab === MINE && <MineBar />}
      {opened && <ModelPage families={families} install={install} />}
      {assetShown && <AssetPage key={assetShown.id} asset={assetShown} families={setFamilies} />}
      {askingDelete && <DeleteConfirm key={askingDelete.map((asset) => asset.id).join(" ")} assets={askingDelete} />}
      {linking && <LinksSheet onClose={() => setLinking(false)} />}
      {menu && <TileMenu at={menu.at} label={t("models.menu.title", { name: menu.card.name })} items={menuOf(menu.card)} onClose={() => setMenu(null)} />}
    </div>
  );
}
