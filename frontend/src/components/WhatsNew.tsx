import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Sparkles, X, ExternalLink } from "lucide-react";
import newsData from "../data/news.json";
import { HUB_GRADIENTS, HUB_TEXT, hubMediaUrl, hubText, openHubTarget, reportNotice, useHubState, type HubButton, type HubState } from "../lib/studioHub";
import changelogRaw from "../../../CHANGELOG.md?raw";
import { useEscapeLayer } from "../lib/escape";
import { useModalTab } from "../lib/modalTab";
import { topModal } from "../lib/modal";
import type { MonitorFocus } from "./ResourceMonitor";

type Localized = Record<string, string>;
interface NewsItem {
  id: string;
  date: string;
  release?: string;
  title: Localized;
  body: Localized;
  /** A hub item's: its picture, its buttons in the window's language and its ad label. */
  image?: string | null;
  buttons?: HubButton[];
  ad?: { label: boolean; erid?: string } | null;
}
interface ChangelogSection { key: string; title: string; items: string[] }
interface ChangelogRelease { heading: string; unreleased: boolean; version: string; date: string; sections: ChangelogSection[] }

const BUNDLED = newsData as NewsItem[];

// Hub news go first: a new item reaches the studio without a release; bundled items with the same id are not repeated.
function useNews(lang: string): NewsItem[] {
  const hub: HubState | null = useHubState(lang);
  const fromHub: NewsItem[] = (hub?.items ?? [])
    .filter((item) => item.kind === "news" && item.eligible)
    .map((item) => ({
      id: `hub:${item.id}`,
      date: item.date ?? "",
      title: Object.fromEntries(Object.entries(item.content).map(([l, c]) => [l, c.title])),
      body: Object.fromEntries(Object.entries(item.content).map(([l, c]) => [l, c.body])),
      image: item.image,
      buttons: hubText(item, lang)?.buttons ?? [],
      ad: item.ad,
    }))
    .filter((n) => !BUNDLED.some((b) => b.id === n.id.slice(4)))
    .sort((a, b) => b.date.localeCompare(a.date));
  return [...fromHub, ...BUNDLED];
}

const pick = (text: Localized, lang: string): string => text[lang] ?? text.en ?? Object.values(text)[0] ?? "";
const SEEN_KEY = "art-seen-news";

function readSeen(): string | null {
  return localStorage.getItem(SEEN_KEY);
}

function writeSeen(id: string): void {
  localStorage.setItem(SEEN_KEY, id);
}

function parseChangelog(raw: string): ChangelogRelease[] {
  const releases: ChangelogRelease[] = [];
  let release: ChangelogRelease | null = null;
  let section: ChangelogSection | null = null;
  for (const line of raw.split(/\r?\n/)) {
    // Release headings are "## <version> — <date>" ("## Unreleased — <version>" for the pending one).
    const head = line.match(/^## (\S+) — (\S+)/);
    if (head) {
      const unreleased = head[1] === "Unreleased";
      release = { heading: line.slice(3), unreleased, version: unreleased ? head[2] : head[1], date: unreleased ? "" : head[2], sections: [] };
      releases.push(release);
      section = null;
      continue;
    }
    const sec = line.match(/^### (.+)/);
    if (sec && release) {
      section = { key: sec[1].trim().toLowerCase(), title: sec[1].trim(), items: [] };
      release.sections.push(section);
      continue;
    }
    if (!section) continue;
    const item = line.match(/^- (.+)/);
    if (item) section.items.push(item[1]);
    else if (/^\s{2,}\S/.test(line) && section.items.length) section.items[section.items.length - 1] += " " + line.trim();
  }
  return releases.filter((r) => r.sections.some((s) => s.items.length));
}

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)]+\)|https?:\/\/[^\s)]+)/g;

function inline(text: string, key: string): ReactNode[] {
  return text.split(INLINE).map((piece, i) => {
    const k = `${key}-${i}`;
    if (piece.startsWith("**") && piece.endsWith("**") && piece.length > 4)
      return <strong key={k} className="font-semibold text-[var(--color-text)]">{piece.slice(2, -2)}</strong>;
    if (piece.startsWith("`") && piece.endsWith("`") && piece.length > 2)
      return <code key={k} className="mono text-[12px]">{piece.slice(1, -1)}</code>;
    const md = piece.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/);
    if (md) return <a key={k} href={md[2]} target="_blank" rel="noreferrer" className="text-[var(--color-accent)] hover:underline">{md[1]}</a>;
    if (/^https?:\/\//.test(piece)) return <a key={k} href={piece} target="_blank" rel="noreferrer" className="text-[var(--color-accent)] hover:underline break-all">{piece}</a>;
    return piece;
  });
}

export function NewsBody({ text }: { text: string }) {
  return (
    <div className="mt-2 space-y-2.5 text-[13px] leading-relaxed text-[var(--color-muted)]">
      {text.split(/\n\s*\n/).map((block, i) => {
        const lines = block.split("\n").filter((l) => l.trim());
        if (lines.length && lines.every((l) => l.trimStart().startsWith("- "))) {
          return (
            <ul key={i} className="list-disc space-y-1.5 pl-5 marker:text-[var(--color-muted)]">
              {lines.map((l, j) => <li key={j}>{inline(l.trimStart().slice(2), `${i}-${j}`)}</li>)}
            </ul>
          );
        }
        return <p key={i}>{inline(block, String(i))}</p>;
      })}
    </div>
  );
}

function NewsTab({ lang, news: NEWS }: { lang: string; news: NewsItem[] }) {
  const { t } = useTranslation();
  // the hub's news count as its notices do: seen once a launch, clicks by button or link
  const hubIds = NEWS.filter((n) => n.id.startsWith("hub:")).map((n) => n.id.slice(4)).join(",");
  useEffect(() => {
    for (const id of hubIds ? hubIds.split(",") : []) reportNotice(id, "shown").catch((e: Error) => console.warn("[hub] news shown not recorded:", e.message));
  }, [hubIds]);
  if (NEWS.length === 0) return <p className="text-[13px] text-[var(--color-muted)] py-6 text-center">{t("news.empty")}</p>;
  const press = (n: NewsItem, button: HubButton, index: number) => {
    const id = n.id.slice(4);
    reportNotice(id, button.action === "dismiss" ? "dismissed" : "clicked", button.action === "dismiss" ? undefined : `b${index}`)
      .catch((err: Error) => console.warn("[hub] news button not recorded:", err.message));
    if (button.action === "url" && button.url) window.open(button.url, "_blank", "noreferrer");
    if (button.action === "open" && button.target) openHubTarget(button.target);
  };
  return (
    <div className="space-y-3">
      {NEWS.map((n) => (
        <article key={n.id} className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] p-3.5"
          onClickCapture={(e) => {
            if (!(e.target as HTMLElement).closest("a") || !n.id.startsWith("hub:")) return;
            reportNotice(n.id.slice(4), "clicked", "link").catch((err: Error) => console.warn("[hub] news click not recorded:", err.message));
          }}>
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-[14px] font-semibold">{pick(n.title, lang)}</h3>
            {n.date && <time className="text-[11px] text-[var(--color-muted)] shrink-0 tabnum" dateTime={n.date}>{new Date(n.date).toLocaleDateString(lang)}</time>}
          </div>
          {n.image && <img src={hubMediaUrl(n.image)} alt="" className="mt-2 max-h-56 w-full rounded-md object-cover" />}
          <NewsBody text={pick(n.body, lang)} />
          {n.ad?.label && <p className="mt-2 text-[11px] text-[var(--color-muted)]">{n.ad.erid ? t("hub.adErid", { erid: n.ad.erid }) : t("hub.ad")}</p>}
          {n.buttons && n.buttons.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {n.buttons.map((button, index) => (
                <button key={index} type="button" onClick={() => press(n, button, index)}
                  className={button.style === "primary" ? "px-3 py-1.5 rounded-lg text-[12px] font-semibold hover:opacity-90" : "px-3 py-1.5 rounded-lg text-[12px] border border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-surface)]"}
                  style={button.style === "primary" ? { background: HUB_GRADIENTS.sunset, color: HUB_TEXT.sunset } : undefined}>
                  {button.label}
                </button>
              ))}
            </div>
          )}
          {n.release && (
            <a href={n.release} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-[12px] text-[var(--color-accent)] hover:underline">
              {t("news.releaseNotes")}<ExternalLink size={11} />
            </a>
          )}
        </article>
      ))}
    </div>
  );
}

function ChangelogTab() {
  const { t } = useTranslation();
  const releases = useMemo(() => parseChangelog(changelogRaw), []);
  const sectionTitle = (s: ChangelogSection): string => {
    switch (s.key) {
      case "added": return t("news.sections.added");
      case "changed": return t("news.sections.changed");
      case "fixed": return t("news.sections.fixed");
      default: return s.title;
    }
  };
  return (
    <div>
      <p className="text-[11px] text-[var(--color-muted)] mb-3">{t("news.changelogNote")}</p>
      <div className="space-y-5">
        {releases.map((r) => (
          <section key={r.heading}>
            <h3 className="text-[14px] font-semibold flex items-baseline gap-2">
              <span>{r.unreleased ? `${t("news.unreleased")} · ${r.version}` : `v${r.version}`}</span>
              {!r.unreleased && <time className="text-[11px] font-normal text-[var(--color-muted)] tabnum" dateTime={r.date}>{r.date}</time>}
            </h3>
            {r.sections.filter((s) => s.items.length).map((s) => (
              <div key={s.key} className="mt-2">
                <div className="text-[11px] uppercase tracking-wide text-[var(--color-accent)] mb-1">{sectionTitle(s)}</div>
                <ul className="list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-[var(--color-muted)] marker:text-[var(--color-muted)]">
                  {s.items.map((it, i) => <li key={i}>{inline(it, `${r.heading}-${s.key}-${i}`)}</li>)}
                </ul>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}

type Tab = "news" | "changelog";

function WhatsNewModal({ active, onClose, news, restoreFocus }: {
  active: boolean;
  onClose: () => void;
  news: NewsItem[];
  restoreFocus: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [tab, setTab] = useState<Tab>(news.length ? "news" : "changelog");
  const dialog = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const monitorSlot = useRef<HTMLDivElement>(null);
  const monitorScope = useId();
  const scrollTop = useRef(0);
  const lastFocused = useRef<HTMLElement | MonitorFocus | null>(null);
  const dismiss = () => {
    if (!active) return;
    const focused = document.activeElement;
    if (topModal(document) === dialog.current && (focused === document.body || dialog.current?.contains(focused))) restoreFocus();
    onClose();
  };
  useEscapeLayer(dismiss, active, true, dialog);
  useModalTab(dialog, active);
  useLayoutEffect(() => {
    const surface = dialog.current!;
    const trackFocus = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement) || event.target === surface) return;
      const control = event.target.dataset.monitorFocus;
      lastFocused.current = control === "chip" || control === "readings" ? control : event.target;
    };
    surface.addEventListener("focusin", trackFocus);
    return () => surface.removeEventListener("focusin", trackFocus);
  }, []);
  useLayoutEffect(() => {
    if (!active) return;
    const surface = dialog.current!;
    const pane = content.current!;
    const slot = monitorSlot.current!;
    const offset = scrollTop.current;
    const previous = lastFocused.current;
    const control = typeof previous === "string" ? previous : null;
    const canRestoreFocus = () => topModal(document) === surface;
    pane.scrollTop = offset;

    const restoreMonitor = () => {
      const chip = slot.querySelector<HTMLElement>('[data-monitor-focus="chip"]');
      if (!chip) return false;
      const target = control === "readings" ? slot.querySelector<HTMLElement>('[data-monitor-focus="readings"]') : chip;
      if (!target) return false;
      if (control && document.activeElement === surface && canRestoreFocus()) {
        target.focus({ preventScroll: true });
      }
      return true;
    };
    if (canRestoreFocus()) {
      if (control) surface.focus({ preventScroll: true });
      else if (previous instanceof HTMLElement && surface.contains(previous)) previous.focus({ preventScroll: true });
      else close.current?.focus({ preventScroll: true });
    }
    let observer: MutationObserver | undefined;
    // The portal can attach after this layout effect, changing both the controls and the scroll range.
    if ((control || offset !== 0) && !restoreMonitor()) {
      observer = new MutationObserver(() => {
        if (!restoreMonitor()) return;
        pane.scrollTop = offset;
        observer?.disconnect();
      });
      observer.observe(slot, { childList: true, subtree: true });
    }
    return () => {
      scrollTop.current = pane.scrollTop;
      observer?.disconnect();
    };
  }, [active]);
  useLayoutEffect(() => {
    const previous = lastFocused.current;
    if (active && document.activeElement === document.body && previous instanceof HTMLElement &&
        !previous.isConnected && topModal(document) === dialog.current) {
      close.current?.focus({ preventScroll: true });
    }
  }, [active, news]);
  const tabCls = (on: boolean) =>
    `px-3 py-1.5 rounded-md text-[13px] transition-colors ${on ? "bg-[var(--color-surface-2)] text-[var(--color-text)] border border-[var(--color-border)]" : "text-[var(--color-muted)] hover:text-[var(--color-text)] border border-transparent"}`;
  return (
    <div inert={!active} className={`fixed inset-0 z-50 grid place-items-center glass-scrim anim-fade ${active ? "" : "invisible"}`} onClick={dismiss}>
      <div ref={dialog} role="dialog" aria-modal={active ? true : undefined} aria-label={t("news.title")} tabIndex={-1}
        className="w-[min(92vw,680px)] max-h-[86dvh] flex flex-col overflow-hidden rounded-xl glass-panel anim-pop px-5 py-[min(1.25rem,3dvh)]" onClick={(e) => e.stopPropagation()}>
        <div className="flex shrink-0 items-center justify-between mb-[min(0.75rem,2dvh)]">
          <span className="flex items-center gap-2 font-semibold"><Sparkles size={17} className="text-[var(--color-accent)]" />{t("news.title")}</span>
          <button ref={close} type="button" onClick={dismiss} aria-label={t("news.close")} className="text-[var(--color-muted)] hover:text-[var(--color-text)]"><X size={16} /></button>
        </div>
        <div className="flex min-h-0 flex-col overflow-y-auto">
          <div className="flex shrink-0 gap-1.5 mb-[min(1rem,2dvh)]">
            <button type="button" onClick={() => setTab("news")} className={tabCls(tab === "news")}>{t("news.tabNews")}</button>
            <button type="button" onClick={() => setTab("changelog")} className={tabCls(tab === "changelog")}>{t("news.tabChangelog")}</button>
          </div>
          <div ref={content} tabIndex={0} className="min-h-0 overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-accent)]">
            {tab === "news" ? <NewsTab lang={i18n.language} news={news} /> : <ChangelogTab />}
          </div>
          <div ref={monitorSlot} data-resource-monitor-slot data-news-monitor-slot={monitorScope}
            className="flex shrink-0 justify-end border-t border-[var(--color-border)] mt-[min(0.75rem,2dvh)] pt-[min(0.75rem,2dvh)] empty:hidden" />
        </div>
      </div>
    </div>
  );
}

export default function WhatsNew({ showTrigger, moreTrigger, request, active, opener, onOpen, onClose }: {
  showTrigger: boolean;
  moreTrigger: RefObject<HTMLButtonElement | null>;
  request: number;
  active: boolean;
  opener: HTMLElement | null;
  onOpen: (opener: HTMLElement) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const NEWS = useNews(i18n.language);
  const latest = NEWS.length ? NEWS[0].id : null;
  const [seen, setSeen] = useState<string | null>(readSeen);
  const [shownRequest, setShownRequest] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  if (active && request !== shownRequest) {
    setShownRequest(request);
    if (latest !== null) setSeen(latest);
  } else if (request === 0 && shownRequest !== 0) {
    setShownRequest(0);
  }
  useEffect(() => {
    if (seen !== null) writeSeen(seen);
  }, [seen]);
  const unseen = latest !== null && seen !== latest;
  const restoreFocus = () => {
    const target = opener?.isConnected ? opener : trigger.current ?? moreTrigger.current;
    target?.focus({ preventScroll: true });
  };
  return (
    <>
      {showTrigger && <button ref={trigger} type="button" onClick={(event) => onOpen(event.currentTarget)} title={t("news.title")} aria-label={t("news.title")}
        className="relative p-1.5 rounded-md text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors">
        <Sparkles size={16} />
        {unseen && <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[var(--color-accent)]" />}
      </button>}
      {shownRequest !== 0 && <WhatsNewModal active={active} onClose={onClose} news={NEWS} restoreFocus={restoreFocus} />}
    </>
  );
}
