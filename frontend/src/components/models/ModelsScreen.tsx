import { useEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, Loader2, Search } from "lucide-react";
import { named } from "../../lib/a11y";
import { typingIn } from "../../lib/shortcuts";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { InstallConfirm } from "../create/ModelInstall";
import { useModelInstall } from "../create/useModelInstall";
import Failure from "./Failure";
import KeySheet from "./KeySheet";
import ModelPage from "./ModelPage";
import ModelTile from "./ModelTile";
import SetTiles from "./SetTiles";
import { KINDS, matchesWord, PERIODS, programFamilies, recognise, stepIndex, TILE_MAX, TILE_MIN, wantsKey } from "./modelsLogic";
import { MINE, useModels } from "./modelsStore";
import "./models.css";

const reloadSets = () => { void useCreate.getState().load(); };
const SLIDER_STEP = 20;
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
  const families = useMemo(() => programFamilies(sets), [sets]);
  const install = useModelInstall(reloadSets);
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
  const keysOf = useModels((s) => s.keysOf);
  const act = useModels.getState();
  const source = sources.find((one) => one.id === tab);
  const keySource = sources.find((one) => one.id === keysOf);
  const search = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);

  useEffect(() => { void useModels.getState().init(); }, []);

  const setStatusKeys = useStore((s) => s.setStatusKeys);
  useEffect(() => {
    setStatusKeys([
      { keys: "/", label: t("models.keysLine.search") },
      { keys: "← → ↑ ↓", label: t("models.keysLine.move") },
      { keys: "Enter", label: t("models.keysLine.open") },
      { keys: "Esc", label: t("models.keysLine.close") },
    ]);
    return () => setStatusKeys(null);
  }, [setStatusKeys, t]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || typingIn(event.target)) return;
      if (event.key !== "/" && event.code !== "Slash") return;
      const now = useModels.getState();
      if (now.opened || now.keysOf) return;
      event.preventDefault();
      search.current?.focus();
      search.current?.select();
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
  const shownSets = mineText.trim() ? sets.filter((card) => matchesWord(card.name, mineText)) : sets;

  return (
    <div className="md-screen" style={{ "--md-tile": `${tile}px` } as CSSProperties}>
      <InstallConfirm install={install} />
      <header className="md-head">
        <div className="md-row">
          <span className="md-kick">{t("models.title")}</span>
          <div className="md-seg" role="tablist" aria-label={t("models.sources")}>
            <button type="button" role="tab" aria-selected={tab === MINE} className={tab === MINE ? "on" : ""} onClick={() => act.setTab(MINE)}>{t("models.mine")}</button>
            {sources.map((one) => (
              <span key={one.id} className="md-tab">
                <button type="button" role="tab" aria-selected={tab === one.id} className={tab === one.id ? "on" : ""} onClick={() => act.setTab(one.id)}>{one.name}</button>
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
              onChange={(event) => act.setText(event.target.value)}
              onPaste={(event) => { if (openFound(event.clipboardData.getData("text"))) event.preventDefault(); }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                if (!openFound(text) && source) void act.search();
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
              <button type="button" className={`md-pick${filters.families.length === 0 ? " on" : ""}`} aria-pressed={filters.families.length === 0} onClick={act.anyBase}>{t("models.anyBase")}</button>
              {families.map((family) => {
                const on = filters.families.includes(family.id);
                return <button key={family.id} type="button" className={`md-pick${on ? " on" : ""}`} aria-pressed={on} onClick={() => act.toggleFamily(family.id)}>{family.name}</button>;
              })}
            </div>
            <span className="md-grow" />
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

      <div ref={body} className="md-body">
        {sourcesProblem && <Failure row view={sourcesProblem} onRetry={() => { void act.loadSources(); }} />}
        {!source && (
          <>
            {setsError && <p className="md-note bad" role="alert">{setsError}</p>}
            {install.error && <p className="md-note bad" role="alert">{install.error}</p>}
            {shownSets.length > 0 && <div className="md-grid" onKeyDown={gridKey}><SetTiles sets={shownSets} families={families} install={install} /></div>}
            {sets.length > 0 && shownSets.length === 0 && <div className="md-empty"><div className="md-empty-title">{t("models.empty.title")}</div><div>{t("models.mineNoMatch")}</div></div>}
          </>
        )}
        {source && phase === "failed" && problem && <Failure view={problem} onRetry={() => { void act.search(); }} />}
        {source && phase === "loading" && <div className="md-rowline" role="status"><Loader2 size={16} className="animate-spin" />{t("models.loading")}</div>}
        {source && phase === "ready" && items.length === 0 && (
          <div className="md-empty"><div className="md-empty-title">{t("models.empty.title")}</div><div>{t("models.empty.hint")}</div></div>
        )}
        {source && items.length > 0 && (
          <>
            <div className="md-grid" onKeyDown={gridKey}>
              {items.map((card) => (
                <ModelTile key={`${card.source}:${card.id}`} card={card} families={families} tile={tile} adult={adult} onOpen={() => { void act.open({ source: card.source, id: card.id }); }} />
              ))}
            </div>
            {moreProblem && <Failure row view={moreProblem} onRetry={() => { void act.retryMore(); }} />}
            {loadingMore && <div className="md-rowline" role="status"><Loader2 size={16} className="animate-spin" />{t("models.loadingMore")}</div>}
            {!next && <div className="md-rowline end">{t("models.end")}</div>}
            <div ref={sentinel} className="md-sentinel" />
          </>
        )}
      </div>

      {opened && <ModelPage families={families} install={install} />}
      {keySource && <KeySheet key={keySource.id} source={keySource} />}
    </div>
  );
}
