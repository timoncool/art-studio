import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../lib/api";
import { useEscapeLayer } from "../../lib/escape";
import { SETTINGS_CHANGED, useChanged } from "../../lib/mcpBridge";
import { cachedMarketplace, importMarketplace, type MarketplaceEntry, type MarketplacePlatform } from "./client";

type MarketplaceTextKey = `plugins.marketplace.${"tab" | "search" | "stars" | "date" | "empty" | "unavailable" | "details"
  | `sort.${"label" | "stars" | "date" | "name"}`
  | `tier.${"label" | MarketplaceEntry["tier"]}`
  | `platform.${"label" | "unknown" | "incompatible"}`}`;
export type MarketplaceTranslation = (key: MarketplaceTextKey, args?: { name?: string; code?: string }) => string;

type Selection = { entry: MarketplaceEntry; trigger: HTMLButtonElement };

const sortLabels = {
  stars: "plugins.marketplace.sort.stars",
  date: "plugins.marketplace.sort.date",
  name: "plugins.marketplace.sort.name",
} as const;
const scopeLabels = {
  loopback: "pluginRegistry.loopback",
  internet: "pluginRegistry.internet",
  plugin_data: "pluginRegistry.pluginData",
  projects_read: "pluginRegistry.projectsRead",
} as const;
const control = "rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-1.5 text-[13px] focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]";

function browserPlatform(agent: string): MarketplacePlatform | null {
  if (/Windows NT.*(?:Win64; x64|x86_64)/i.test(agent)) return "windows-x86_64";
  if (/Linux x86_64/i.test(agent)) return "linux-x86_64";
  if (/(?:Macintosh|Mac OS X).*(?:arm64|aarch64)/i.test(agent)) return "macos-aarch64";
  return null;
}

function indexDate(text: string): number {
  return /^\d{4}-\d{2}-\d{2}(?:T.*(?:Z|[+-]\d{2}:\d{2}))?$/.test(text) ? Date.parse(text) : NaN;
}

function MarketplaceDetails({ selection, onClose }: { selection: Selection; onClose: () => void }) {
  const { t } = useTranslation();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const { entry, trigger } = selection;
  useEscapeLayer(onClose);

  useEffect(() => {
    const panel = dialog.current;
    panel?.showModal();
    close.current?.focus();
    return () => {
      panel?.close();
      if (trigger.isConnected) trigger.focus();
    };
  }, [trigger]);

  const { id, version, name, permissions } = entry.manifest;
  const groups = [
    { key: "pluginRegistry.network", scopes: permissions.network.map((scope) => scopeLabels[scope]) },
    { key: "pluginRegistry.folders", scopes: permissions.folders.map((scope) => scopeLabels[scope]) },
    { key: "pluginRegistry.processes", scopes: permissions.processes ? ["pluginRegistry.launchProcesses" as const] : [] },
  ] as const;

  return (
    <dialog ref={dialog} aria-labelledby={title} onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="m-auto max-h-[90dvh] w-[min(24rem,calc(100%_-_2rem))] overflow-y-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-overlay)] p-4 text-[var(--color-text)] backdrop:bg-[color-mix(in_srgb,var(--color-bg)_70%,transparent)]">
      <h2 id={title} className="break-words text-[15px] font-semibold">{name}</h2>
      <p className="mono mt-1 flex flex-wrap gap-x-2 break-all text-[12px] text-[var(--color-muted)]">
        <span>{id}</span><span>{version}</span>
      </p>
      <dl className="my-4 divide-y divide-[var(--color-border)] rounded-lg border border-[var(--color-border)] text-[13px]">
        {groups.map(({ key, scopes }) => (
          <div key={key} className="px-3 py-2">
            <dt className="font-medium">{t(key)}</dt>
            <dd className="mt-1 text-[var(--color-muted)]">
              {scopes.length ? <ul>{scopes.map((scope) => <li key={scope}>{t(scope)}</li>)}</ul> : t("pluginRegistry.scopeNone")}
            </dd>
          </div>
        ))}
      </dl>
      {permissions.gpu && <p className="mb-4 rounded-lg border border-[var(--color-border)] px-3 py-2 text-[13px] font-medium">{t("pluginRegistry.exclusiveGpu")}</p>}
      <div className="flex justify-end">
        <button ref={close} type="button" className={control} onClick={onClose}>{t("a11y.close")}</button>
      </div>
    </dialog>
  );
}

const importPhases = {
  idle: 0,
  loading: 1,
  ready: 2,
  stale: 3,
  error: 4,
} as const;
type ImportPhase = (typeof importPhases)[keyof typeof importPhases];

function MarketplaceImport({ onImported }: { onImported: () => void }) {
  const { t } = useTranslation();
  const index = useRef<HTMLInputElement>(null);
  const signature = useRef<HTMLInputElement>(null);
  const upload = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<ImportPhase>(importPhases.idle);
  useEffect(() => () => upload.current?.abort(), []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const document = index.current?.files?.item(0);
    const detached = signature.current?.files?.item(0);
    if (!document || !detached || upload.current) return;
    const controller = new AbortController();
    upload.current = controller;
    setPhase(importPhases.loading);
    try {
      await importMarketplace(document, detached, controller.signal);
      if (!controller.signal.aborted) {
        setPhase(importPhases.ready);
        onImported();
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setPhase(error instanceof ApiError && error.code === "plugins_index_stale" ? importPhases.stale : importPhases.error);
      }
    } finally {
      if (upload.current === controller) upload.current = null;
    }
  };

  return (
    <details className="rounded-lg border border-[var(--color-border)] p-3 text-[13px]">
      <summary className="cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]">
        {t("pluginRegistry.importCatalogue")}
      </summary>
      <form className="mt-3 space-y-3" onSubmit={(event) => void submit(event)}>
        <label className="flex min-w-0 flex-col gap-1">
          {t("pluginRegistry.catalogueFile")}
          <input ref={index} className={`${control} max-w-full`} type="file" accept=".json,application/json" required />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          {t("pluginRegistry.signatureFile")}
          <input ref={signature} className={`${control} max-w-full`} type="file" required />
        </label>
        <button className={control} type="submit" aria-disabled={phase === importPhases.loading}>
          {t("pluginRegistry.importCatalogue")}
        </button>
        {phase === importPhases.loading && <p role="status">{t("lazy.loading")}</p>}
        {phase === importPhases.ready && <p role="status">{t("pluginRegistry.catalogueImported")}</p>}
        {(phase === importPhases.stale || phase === importPhases.error) && (
          <p role="alert" className="text-[var(--color-warn)]">
            {t(phase === importPhases.stale ? "pluginRegistry.catalogueStale" : "pluginRegistry.catalogueInvalid")}
          </p>
        )}
      </form>
    </details>
  );
}

export default function MarketplacePane({ active }: { active: boolean }) {
  const { t: translate, i18n } = useTranslation();
  const t = translate as typeof translate & MarketplaceTranslation;
  const [index, setIndex] = useState<Awaited<ReturnType<typeof cachedMarketplace>> | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const read = useRef<AbortController | null>(null);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<keyof typeof sortLabels>("stars");
  const [selection, setSelection] = useState<Selection | null>(null);

  const refresh = useCallback(() => {
    read.current?.abort();
    setAttempt((current) => current + 1);
  }, []);
  useChanged(SETTINGS_CHANGED, ({ changed }) => {
    if (active && (changed === "plugins" || changed === "everything")) refresh();
  });

  useEffect(() => {
    if (!active) return;
    const refreshVisible = () => {
      if (!document.hidden) refresh();
    };
    window.addEventListener("focus", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      window.removeEventListener("focus", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [active, refresh]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    read.current = controller;
    void cachedMarketplace(controller.signal).then(
      (index) => {
        if (!controller.signal.aborted) {
          setIndex(index);
          setReadError(null);
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setReadError(error instanceof ApiError ? error.code : "plugins_marketplace_unavailable");
        }
      },
    );
    return () => controller.abort();
  }, [active, attempt]);

  if (!active) return null;
  if (!index && !readError) return <p role="status" className="p-4 text-[13px]">{t("lazy.loading")}</p>;
  const locale = i18n.language;
  const platform = browserPlatform(navigator.userAgent);
  const blocked = index && new Set(index.blocked_ids);
  const query = search.trim().toLocaleLowerCase(locale);
  const byName = new Intl.Collator(locale, { sensitivity: "base" }).compare;
  const formatStars = new Intl.NumberFormat(locale);
  const formatDate = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const rows = index?.entries
    .filter(({ manifest, description, stars, updated_at, tier, releases }) =>
      [manifest.name, manifest.author, description, String(stars), updated_at, tier, ...releases.map(({ platform }) => platform)]
        .some((field) => field.toLocaleLowerCase(locale).includes(query)))
    .map((entry) => ({ entry, date: indexDate(entry.updated_at) }))
    .sort((a, b) => {
      if (sort === "stars" && a.entry.stars !== b.entry.stars) return b.entry.stars - a.entry.stars;
      if (sort === "date") {
        if (Number.isNaN(a.date) !== Number.isNaN(b.date)) return Number.isNaN(a.date) ? 1 : -1;
        if (Number.isFinite(a.date) && a.date !== b.date) return b.date - a.date;
      }
      return byName(a.entry.manifest.name, b.entry.manifest.name);
    });

  return (
    <section className="space-y-3 px-4 py-5">
      {readError && (
        <div className="space-y-2">
          <p role="alert" data-error-code={readError} className="text-[13px] text-[var(--color-warn)]">
            {t("plugins.marketplace.unavailable", { code: readError })}
          </p>
          <button type="button" className={control} onClick={refresh}>{t("shell.problem.retry")}</button>
        </div>
      )}
      {rows && <>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-[13px]">
          {t("plugins.marketplace.search")}
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} className={control} />
        </label>
        <label className="flex flex-col gap-1 text-[13px]">
          {t("plugins.marketplace.sort.label")}
          <select value={sort} onChange={(event) => setSort(event.target.value as keyof typeof sortLabels)} className={control}>
            {Object.entries(sortLabels).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
          </select>
        </label>
      </div>
      {rows.length === 0 ? <p role="status" className="text-[13px] text-[var(--color-muted)]">{t("plugins.marketplace.empty")}</p> : (
        <ul className="divide-y divide-[var(--color-border)] rounded-lg border border-[var(--color-border)]">
          {rows.map(({ entry, date }) => {
            const { id, name, author } = entry.manifest;
            const platforms = entry.releases.map((release) => release.platform);
            const status = blocked?.has(id) ? t("pluginRegistry.blocked")
              : platform === null ? t("plugins.marketplace.platform.unknown")
              : !platforms.includes(platform) ? t("plugins.marketplace.platform.incompatible") : null;
            return (
              <li key={id} className="space-y-2 px-3 py-3 text-[13px]">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 break-words">
                    <h2 className="font-semibold">{name}</h2>
                    <p className="text-[var(--color-muted)]">{author}</p>
                  </div>
                  <button type="button" aria-haspopup="dialog" className={control}
                    onClick={(event) => setSelection({ entry, trigger: event.currentTarget })}>
                    {t("plugins.marketplace.details", { name })}
                  </button>
                </div>
                <p className="break-words">{entry.description}</p>
                <dl className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-[var(--color-muted)]">
                  <div><dt>{t("plugins.marketplace.stars")}</dt><dd>{formatStars.format(entry.stars)}</dd></div>
                  <div><dt>{t("plugins.marketplace.date")}</dt><dd>{Number.isNaN(date) ? entry.updated_at : formatDate.format(date)}</dd></div>
                  <div><dt>{t("plugins.marketplace.tier.label")}</dt><dd>{t(`plugins.marketplace.tier.${entry.tier}`)}</dd></div>
                  <div><dt>{t("plugins.marketplace.platform.label")}</dt><dd>{platforms.join(", ")}</dd></div>
                </dl>
                {status && <p className="text-[var(--color-warn)]">{status}</p>}
              </li>
            );
          })}
        </ul>
      )}
      {selection && <MarketplaceDetails selection={selection} onClose={() => setSelection(null)} />}
      </>}
      <MarketplaceImport onImported={() => {
        setSelection(null);
        refresh();
      }} />
    </section>
  );
}
