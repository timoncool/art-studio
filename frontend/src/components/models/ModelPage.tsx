import RichText from "../RichText";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BadgeDollarSign, Bell, BellOff, Eye, EyeOff, Star, StarOff, ChevronLeft, ChevronRight, CircleSlash, Download, ExternalLink, FolderOpen, GitFork, KeyRound, Loader2, RotateCw, Sparkles, UserCheck, UserMinus, X } from "lucide-react";
import { named } from "../../lib/a11y";
import type { Entry, Example, FileRef, Version } from "../../lib/catalog";
import { useEscapeLayer } from "../../lib/escape";
import { fmtBytes } from "../../lib/format";
import { heard } from "../../lib/keyStore";
import { typingIn } from "../../lib/shortcuts";
import { useCreate } from "../create/createStore";
import { isNotInstalled } from "../create/modelDownload";
import { InstallBar, InstallButton } from "../create/ModelInstall";
import type { ModelInstall } from "../create/useModelInstall";
import { exampleFacts } from "./exampleFacts";
import ExampleGenerate from "./ExampleGenerate";
import Lightbox from "../viewer/Lightbox";
import type { LightboxItem } from "../viewer/lightboxLogic";
import { useAssets } from "./assetsStore";
import Cover from "./Cover";
import Failure from "./Failure";
import InstallSheet from "./InstallSheet";
import LoraSheet from "./LoraSheet";
import { AccessMark } from "./ModelTile";
import { authorKey, baseWord, blurRadius, dateWord, earlierOf, exampleLoras, exampleRecipe, fileJobId, fileVerdict, ignoredModel, ignoredOf, ignoredVersion, modelSiteUrl, picksSum, shownJob, versionMarks, type Family } from "./modelsLogic";
import { MINE, useModels } from "./modelsStore";
import { fileKey, ofPage, usePicks } from "./picksStore";
import { addToPrompt, cancelExampleDownload, sendToCreate } from "./toCreate";

const EXAMPLE_TILE = 220;
const LONG_LINES = 8;
const LINE_LETTERS = 90;
const HASH_SHOWN = 10;
const FACTS = [
  ["steps", "create.steps"], ["cfg", "viewer.guidance"], ["sampler", "viewer.sampler"], ["scheduler", "viewer.scheduler"], ["seed", "library.seed"], ["size", "library.size"],
] as const;

const isLong = (text: string) => text.split("\n").length > LONG_LINES || text.length > LONG_LINES * LINE_LETTERS;
const plain = (value: unknown): string | null => (typeof value === "number" || (typeof value === "string" && value.trim() !== "") ? String(value) : null);

function viewerItem(example: Example, at: number, previewOnly: boolean): LightboxItem {
  const { media, params } = example;
  const thumb = media.preview_url ?? media.url;
  return {
    id: String(at), prompt: example.prompt ?? "", width: media.width ?? 0, height: media.height ?? 0,
    ...exampleFacts(params),
    remote: { file: previewOnly ? thumb : media.url, thumb },
  };
}

function Licence({ entry }: { entry: Entry }) {
  const { t } = useTranslation();
  const { licence } = entry;
  const rights = [
    licence.commercial == null ? null : { on: licence.commercial, Icon: BadgeDollarSign, words: licence.commercial ? t("models.licence.commercialYes") : t("models.licence.commercialNo") },
    licence.derivatives == null ? null : { on: licence.derivatives, Icon: GitFork, words: licence.derivatives ? t("models.licence.derivativesYes") : t("models.licence.derivativesNo") },
    licence.credit_required == null ? null : { on: !licence.credit_required, Icon: UserCheck, words: licence.credit_required ? t("models.licence.creditYes") : t("models.licence.creditNo") },
  ].filter((right) => right !== null);
  if (rights.length === 0 && !licence.name) return <p className="md-quiet">{t("models.licence.unknown")}</p>;
  return (
    <div className="md-rights">
      {rights.map(({ on, Icon, words }) => <span key={words} className={`md-right-mark${on ? "" : " off"}`} {...named(words)}><Icon size={18} /></span>)}
      {licence.name && (licence.url
        ? <a className="md-link" href={licence.url} target="_blank" rel="noreferrer">{licence.name}<ExternalLink size={12} /></a>
        : <span className="md-quiet">{licence.name}</span>)}
    </div>
  );
}

function Body({ entry, version, install, families }: { entry: Entry; version: Version; install: ModelInstall; families: Family[] }) {
  const { t, i18n } = useTranslation();
  const adult = useModels((s) => s.adult);
  const sources = useModels((s) => s.sources);
  const chosen = useModels((s) => s.version);
  const sets = useCreate((s) => s.models);
  const assets = useAssets((s) => s.assets);
  const waiting = useAssets((s) => s.waiting);
  const [whole, setWhole] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [added, setAdded] = useState(false);
  const asked = useModels((s) => s.installing);
  const installing = version.files.find((file) => file.name === asked);
  const setInstalling = (file: FileRef | null) => useModels.getState().setInstalling(file ? file.name : null);
  const [lorasOf, setLorasOf] = useState<Example | null>(null);
  const source = sources.find((one) => one.id === entry.source);
  const description = entry.description?.trim() ?? "";
  // Body is keyed by the open entry/version. Never persist this temporary
  // choice or carry it to a different preview after a catalogue refresh.
  const [revealed, setRevealed] = useState<Set<Example>>(() => new Set());
  const blurred = useMemo(() => new Map(version.examples.flatMap(example => {
    const radius = blurRadius(example.media.adult_level, EXAMPLE_TILE, adult);
    return radius > 0 ? [[example, radius] as const] : [];
  })), [version, adult]);
  const allVisible = blurred.size > 0 && Array.from(blurred.keys()).every(example => revealed.has(example));
  const toggle = (example: Example) => setRevealed(previous => {
    const next = new Set(previous);
    if (next.has(example)) next.delete(example);
    else next.add(example);
    return next;
  });
  const shown = useMemo(
    () => version.examples.flatMap((example, at) => example.media.kind === "image" && (!blurred.has(example) || revealed.has(example))
      ? [viewerItem(example, at, blurred.has(example))] : []),
    [version, blurred, revealed],
  );
  const ignoredList = useModels((s) => s.ignored);
  const earlier = useAssets((s) => s.earlier);
  const ignored = useMemo(() => ignoredOf(ignoredList, entry), [ignoredList, entry]);
  const marks = versionMarks(entry.versions, ignored, earlierOf(earlier, entry));
  const setIgnored = (key: string, on: boolean) => useModels.getState().setIgnored(key, on);
  const own = sets.filter((set) => set.family === version.family);
  const absent = own.length > 0 && own.every(isNotInstalled) ? own[0] : null;
  const absentView = absent ? install.view(absent) : null;
  const parts = absentView ? absentView.need.ids.flatMap((id) => install.status?.components.filter((part) => part.id === id).map((part) => part.name) ?? []) : [];
  const free = install.status ? install.status.freeBytes : null;
  const aside = useAssets((s) => s.aside);
  const picks = usePicks((s) => s.picks);
  const seen = shownJob(install.status?.active, aside);
  const batch = picksSum(picks.filter(ofPage(entry)), free);
  const requested = useModels(s => s.opened?.focusFiles);
  const [showAll, setShowAll] = useState(false);
  const selectedFiles = requested ? version.files.filter(file => requested.includes(file.name)) : [];
  const exact = !!requested?.length && selectedFiles.length === requested.length;
  const files = exact && !showAll ? selectedFiles : version.files;
  const selectable = selectedFiles.filter(file => fileVerdict(file, source) === "ready" &&
    !picks.some(one => one.key === fileKey(entry.source, entry.id, version.id, file.name)));
  const allAvailable = selectedFiles.every(file => file.installed || fileVerdict(file, source) === "ready");

  const toCreate = (example: Example) => {
    cancelExampleDownload();
    if (exampleLoras(example).length > 0) return setLorasOf(example);
    if (sendToCreate(example, version.family)) useModels.getState().close();
  };
  const toPrompt = (words: string[]) => {
    addToPrompt(words);
    setAdded(true);
  };
  const toMine = (asset: string) => {
    const models = useModels.getState();
    models.close();
    models.setTab(MINE);
    useAssets.getState().open(asset);
  };

  return (
    <div className="md-cols">
      <div className="md-left">
        {description && (
          <section className="md-block">
            <span className="md-kick">{t("models.page.description")}</span>
            <RichText className={whole || !isLong(description) ? "md-desc" : "md-desc clamp"} text={description} />
            {isLong(description) && <button type="button" className="md-more" aria-expanded={whole} onClick={() => setWhole(!whole)}>{whole ? t("models.page.less") : t("models.page.more")}</button>}
          </section>
        )}
        <section className="md-block">
          <div className="flex flex-wrap items-center gap-2">
            <span className="md-kick">{t("models.page.examples")}</span>
            {blurred.size > 0 && <button type="button" className="md-btn"
              onClick={() => setRevealed(allVisible ? new Set() : new Set(blurred.keys()))}>
              {allVisible ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}
              {t(allVisible ? "models.page.hideAllExamples" : "models.page.showAllExamples")}
            </button>}
          </div>
          {version.examples.length === 0 && <p className="md-quiet">{t("models.page.noExamples")}</p>}
          <div className="md-gallery">
            {version.examples.map((example, at) => {
              const recipe = exampleRecipe(example, null);
              const facts = FACTS.flatMap(([field, label]) => { const value = plain(example.params[field]); return value ? [{ label, value }] : []; });
              const viewable = shown.some((item) => item.id === String(at));
              const radius = blurred.get(example);
              const visible = revealed.has(example);
              const action = t(visible ? "models.page.hideExample" : "models.page.showExample");
              return (
                <figure key={at + ":" + example.media.url} className="md-example">
                  <div className="relative">
                    <button type="button" className="md-example-pic w-full" disabled={!viewable} aria-label={example.prompt || t("viewer.open")} title={viewable ? t("viewer.open") : undefined}
                      onClick={() => setViewing(String(at))}>
                      <Cover media={example.media} blur={visible ? 0 : radius ?? 0} label={entry.name} />
                    </button>
                    {radius !== undefined && <button type="button"
                      className={`absolute inline-flex min-h-8 max-w-[90%] items-center gap-1.5 rounded-lg bg-black/75 px-2.5 text-xs font-medium text-white hover:bg-black/90 focus-visible:outline-2 focus-visible:outline-white ${visible ? "right-2 top-2" : "left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"}`}
                      aria-label={action + " · " + (at + 1)} onClick={() => toggle(example)}>
                      {visible ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}{action}
                    </button>}
                  </div>
                  {(example.prompt || facts.length > 0 || recipe) && (
                    <figcaption>
                      {example.prompt && <p className="md-prompt" title={example.prompt}>{example.prompt}</p>}
                      {facts.length > 0 && <p className="md-facts mono">{facts.map(({ label, value }) => <span key={label}>{t(label)} {value}</span>)}</p>}
                      {recipe && recipe.loras.length > 0 && <p className="md-quiet">{t("models.needs", { list: recipe.loras.join(", ") })}</p>}
                      {recipe && <button type="button" className="md-btn" onClick={() => toCreate(example)}><Sparkles size={14} />{t("models.toCreate")}</button>}
                    </figcaption>
                  )}
                </figure>
              );
            })}
          </div>
        </section>
      </div>

      <div className="md-right">
        <section className="md-block">
          <span className="md-kick">{t("models.page.download")}</span>
          {entry.kind === "checkpoint" && <p className="md-quiet">{t("models.checkpointCheck")}</p>}
          {requested && !exact && <p className="md-quiet" role="status">{t("editions.changed")}</p>}
          {exact && selectedFiles.length < version.files.length && <button type="button" className="md-btn"
            aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
            {t(showAll ? "editions.only" : "editions.all")}
          </button>}
          {exact && selectedFiles.length > 1 && allAvailable && selectable.length > 0 &&
            <button type="button" className="md-btn" onClick={() => {
              for (const file of selectable) usePicks.getState().toggleFile(entry, version.id, file);
            }}>{t("editions.selectParts", { n: selectable.length })}</button>}
          {files.map((file) => {
            const id = fileJobId({ source: entry.source, entry: entry.id, version: version.id, file: file.name });
            const job = seen && seen.ids.includes(id) ? seen : null;
            const row = waiting.find((one) => fileJobId(one.ask) === id);
            const queued = !!row;
            const failed = !!row?.problem;
            const have = file.installed;
            const path = file.installed ? assets.find((asset) => asset.id === file.installed)?.file : undefined;
            const pct = job && job.total > 0 ? Math.round(Math.min(100, (job.downloaded / job.total) * 100)) : 0;
            const idle = !file.installed && !job && !queued;
            const verdict = fileVerdict(file, source);
            const ticked = picks.some((one) => one.key === fileKey(entry.source, entry.id, version.id, file.name));
            return (
              <div key={file.url} className={`md-file${file.installed ? " have" : ""}`}>
                {idle && (
                  <input type="checkbox" className="md-tick" checked={ticked} disabled={verdict !== "ready" && !ticked} aria-label={t("models.pick.tile", { name: file.name })}
                    title={verdict === "key" ? t("models.needsKey") : verdict === "unverified" ? t("models.pick.unverified") : t("models.pick.tile", { name: file.name })}
                    onChange={() => usePicks.getState().toggleFile(entry, version.id, file)} />
                )}
                <span className="md-file-text">
                  <b title={file.name}>{file.name}</b>
                  <small>
                    {file.bytes > 0 ? fmtBytes(file.bytes) : t("models.install.notStated")}{file.quant && <span className="md-chip mono">{file.quant}</span>}
                    <span className={file.installed ? "good" : failed ? "bad" : ""}>
                      {file.installed ? t("setup.installed") : job?.status === "downloading" ? `${t("downloads.phaseDownload")} ${pct}%` : job ? t("models.bar.stopped") : failed ? t("models.alert.failed") : queued ? t("models.bar.waits") : t("create.notInstalled")}
                    </span>
                  </small>
                  {path && <small className="mono" title={path}>{path}</small>}
                  {job && <InstallBar pct={pct} />}
                  {file.needs_key && !file.installed && (
                    <small className="warn">
                      <KeyRound size={12} />{t("models.needsKey")}
                      {source && !source.key_set && <button type="button" className="md-more" onClick={() => useModels.getState().setKeysOf(source.id)}>{t("models.keys.open", { site: source.name })}</button>}
                    </small>
                  )}
                </span>
                {have && <button type="button" className="md-btn" onClick={() => toMine(have)}><FolderOpen size={14} />{t("models.own.show")}</button>}
                {idle && <button type="button" className="md-btn" onClick={() => setInstalling(file)}><Download size={14} />{t("setup.downloadOne")}</button>}
                {row?.problem && !job && <button type="button" className="md-btn" title={row.problem.text ?? undefined} onClick={() => useAssets.getState().retry(row.ask)}><RotateCw size={14} />{t("models.error.retry")}</button>}
              </div>
            );
          })}
          {batch.ready > 0 && (
            <div className="md-acts">
              <button type="button" className="md-btn main" disabled={batch.short > 0} onClick={() => usePicks.getState().download(entry)}><Download size={14} />{t("models.pick.download", { count: batch.ready, size: fmtBytes(batch.bytes) })}</button>
              {batch.short > 0 && free !== null && <span className="md-quiet bad">{t("downloads.noSpace", { need: fmtBytes(batch.bytes), free: fmtBytes(free) })}</span>}
            </div>
          )}
        </section>

        {version.triggers.length > 0 && (
          <section className="md-block">
            <span className="md-kick">{t("models.page.triggers")}</span>
            <div className="md-words">
              {version.triggers.map((word) => <button key={word} type="button" className="md-pick" onClick={() => toPrompt([word])}>{word}</button>)}
            </div>
            <div className="md-acts">
              <button type="button" className="md-btn" onClick={() => toPrompt(version.triggers)}>{t("models.page.allToPrompt")}</button>
              {added && <span className="md-quiet" role="status">{t("models.page.addedToPrompt")}</span>}
            </div>
          </section>
        )}

        <section className="md-block">
          <span className="md-kick">{t("models.page.versions")}</span>
          <div className="md-versions">
            {entry.versions.map((one, at) => {
              const date = dateWord(one.published, i18n.language);
              const hash = one.files.find((file) => file.primary)?.sha256 ?? one.files[0]?.sha256;
              return (
                <button key={one.id} type="button" className={`md-version${one.id === chosen ? " on" : ""}`} aria-pressed={one.id === chosen} onClick={() => useModels.getState().setVersion(one.id)}>
                  <span className="md-version-top">
                    <b>{one.name}</b>
                    {marks[at].inLibrary && <span className="md-chip good">{t("models.mark.inLibrary")}</span>}
                    {marks[at].newer && <span className="md-chip">{t("models.mark.newer")}</span>}
                    {marks[at].otherBase && <span className="md-chip" title={t("models.alert.otherBaseHint")}>{t("models.alert.otherBase")}</span>}
                    {marks[at].earlier && <span className="md-chip">{t("models.done.earlier")}</span>}
                    {marks[at].ignored && <span className="md-chip">{t("models.ignore.mark")}</span>}
                    <AccessMark access={one.access} />
                  </span>
                  <small className="mono">{[date, hash?.slice(0, HASH_SHOWN)].filter(Boolean).join(" · ")}</small>
                </button>
              );
            })}
          </div>
          <div className="md-acts">
            {!version.installed && (
              <button type="button" className="md-btn" aria-pressed={ignored.versions.has(version.id)} onClick={() => setIgnored(ignoredVersion(entry, version.id), !ignored.versions.has(version.id))}>
                {ignored.versions.has(version.id) ? <Bell size={14} /> : <BellOff size={14} />}{ignored.versions.has(version.id) ? t("models.ignore.versionStop") : t("models.ignore.version")}
              </button>
            )}
            <button type="button" className="md-btn" aria-pressed={ignored.model} onClick={() => setIgnored(ignoredModel(entry), !ignored.model)}>
              {ignored.model ? <Bell size={14} /> : <BellOff size={14} />}{ignored.model ? t("models.ignore.modelStop") : t("models.ignore.model")}
            </button>
          </div>
        </section>

        <section className="md-block">
          <span className="md-kick">{t("models.page.licence")}</span>
          <Licence entry={entry} />
        </section>

        {(own.length === 0 || absent) && (
          <section className="md-block">
            <span className="md-kick">{t("models.page.missing")}</span>
            {own.length === 0 && <p className="md-missing"><CircleSlash size={14} />{t("models.noRecipe")}</p>}
            {absent && absentView && (
              <div className="md-file">
                <span className="md-file-text">
                  <b>{absent.name}</b>
                  <small className={absentView.failed ? "bad" : ""} title={absentView.cause}>{absentView.line}</small>
                  {parts.length > 0 && <small>{parts.join(", ")}</small>}
                  {absentView.running && <InstallBar pct={absentView.pct} />}
                </span>
                <InstallButton familyId={absent.family} install={install} view={absentView} />
              </div>
            )}
            {install.error && <p className="md-note bad" role="alert">{install.error}</p>}
          </section>
        )}
      </div>

      {viewing !== null && shown.some(item => item.id === viewing) && <Lightbox items={shown} currentId={viewing} onChange={setViewing} onClose={() => setViewing(null)}
        actions={item => {
          const example = version.examples[Number(item.id)];
          return example && <ExampleGenerate example={example} family={version.family ?? entry.family}
            checkpoint={entry.kind === "checkpoint" ? entry.name : null} close={useModels.getState().close} />;
        }} />}
      {installing && <InstallSheet entry={entry} version={version} file={installing} free={free} families={families} onClose={() => setInstalling(null)} />}
      {lorasOf && <LoraSheet key={lorasOf.media.url} source={entry.source} version={version} example={lorasOf} free={free} onClose={() => setLorasOf(null)} />}
    </div>
  );
}

/** A model's page over the grid: a sheet on the right, the whole screen in a narrow window. Left and right step to the neighbouring tiles, Escape closes. */
export default function ModelPage({ families, install }: { families: Family[]; install: ModelInstall }) {
  const { t } = useTranslation();
  const adult = useModels((s) => s.adult);
  const opened = useModels((s) => s.opened);
  const entry = useModels((s) => s.entry);
  const phase = useModels((s) => s.entryPhase);
  const problem = useModels((s) => s.entryProblem);
  const chosen = useModels((s) => s.version);
  const items = useModels((s) => s.items);
  const stale = useModels((s) => s.rereadProblem);
  const favourites = useModels((s) => s.favourites);
  const banned = useModels((s) => s.banned);
  const act = useModels.getState();
  const sheet = useRef<HTMLElement>(null);
  const last = useRef(opened);
  useEffect(() => { if (opened) last.current = opened; }, [opened]);
  useEscapeLayer(act.close, true, false);

  useEffect(() => {
    sheet.current?.focus();
    return () => {
      const was = last.current;
      if (was) document.querySelector<HTMLElement>(`[data-tile="${CSS.escape(`${was.source}:${was.id}`)}"]`)?.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || typingIn(event.target)) return;
      if (useModels.getState().keysOf || document.querySelector(".lx-overlay, .md-dialog")) return;
      const back = heard(event, "models-left");
      if (!back && !heard(event, "models-right")) return;
      event.preventDefault();
      useModels.getState().step(back ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!opened) return null;
  const at = items.findIndex((card) => card.source === opened.source && card.id === opened.id);
  const card = entry ?? (at >= 0 ? items[at] : null);
  const version = entry?.versions.find((one) => one.id === chosen);
  const base = card ? baseWord(version ?? card, families) : null;
  const favourite = !!card && favourites.some((one) => one.source === card.source && one.id === card.id);
  const hidden = !!card?.author && banned.includes(authorKey(card.source, card.author));
  return (
    <>
      <div className="md-scrim" onClick={act.close} />
      <aside ref={sheet} className="md-sheet" data-under-viewer="" role="dialog" aria-modal="true" aria-label={card?.name ?? t("models.title")} tabIndex={-1}>

        <header className="md-sheet-head">
          <button type="button" className="md-icon" disabled={at <= 0} {...named(t("models.page.previous"))} onClick={() => act.step(-1)}><ChevronLeft size={18} /></button>
          <button type="button" className="md-icon" disabled={at < 0 || at >= items.length - 1} {...named(t("models.page.next"))} onClick={() => act.step(1)}><ChevronRight size={18} /></button>
          <div className="md-sheet-title">
            {card && <b>{card.name}</b>}
            {card && (
              <span className="md-chips">
                {card.author && <small>{card.author}</small>}
                <span className="md-chip" title={card.sub_kind ?? undefined}>{t(`models.kind.${card.kind}`)}</span>
                {base && <span className="md-chip">{base}</span>}
                <AccessMark access={version?.access ?? card.access} />
              </span>
            )}
          </div>
          {card && (
            <button type="button" className="md-icon" aria-pressed={favourite} {...named(favourite ? t("models.fav.remove") : t("models.fav.add"))} onClick={() => act.setFavourite(card, !favourite)}>
              {favourite ? <StarOff size={18} /> : <Star size={18} />}
            </button>
          )}
          {card?.author && (
            <button type="button" className="md-icon" aria-pressed={hidden} {...named(hidden ? t("models.authors.show", { author: card.author }) : t("models.authors.hide", { author: card.author }))}
              onClick={() => act.setBanned(card.source, card.author ?? "", !hidden)}>
              {hidden ? <UserCheck size={18} /> : <UserMinus size={18} />}
            </button>
          )}
          {card && <a className="md-btn" href={modelSiteUrl(card, adult || !!opened?.red)} target="_blank" rel="noreferrer"><ExternalLink size={14} />{t("models.openSite")}</a>}
          <button type="button" className="md-icon" {...named(t("a11y.close"))} onClick={act.close}><X size={18} /></button>
        </header>
        {phase === "loading" && <div className="md-rowline" role="status"><Loader2 size={16} className="animate-spin" />{t("models.loading")}</div>}
        {phase === "failed" && problem && <Failure view={problem} onRetry={() => { void act.open(opened); }} />}
        {phase === "ready" && stale && (
          <>
            <p className="md-quiet md-pad" role="status">{t("models.done.pageStale")}</p>
            <Failure row view={stale} onRetry={() => { void act.reread(); }} />
          </>
        )}
        {phase === "ready" && entry && version && <Body key={`${entry.source}:${entry.id}:${version.id}:${adult}`} entry={entry} version={version} install={install} families={families} />}
        {phase === "ready" && entry && !version && <p className="md-quiet md-pad">{t("models.page.noVersions")}</p>}
      </aside>
    </>
  );
}
