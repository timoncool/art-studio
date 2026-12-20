import { lazy, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Bot, ChevronDown, HelpCircle, Keyboard, Mic, MoreVertical, ScrollText, Search, Settings, Sparkles, X, type LucideIcon } from "lucide-react";
import { SWATCHES, pickSwatch, setAccent } from "../../lib/accent";
import { useFrame } from "../../lib/frame";
import { THEME_EVENT } from "../../lib/theme";
import { COMPACT_BELOW, headerLevel, inMenu, placeOf, type HeaderItem } from "../../lib/headerLevels";
import { useEscapeLayer } from "../../lib/escape";
import { onOpenNews, openNews } from "../../lib/studioHub";
import { useModalTab } from "../../lib/modalTab";
import { isVisibleLayerElement, topModal, useSettingsAboveViewer } from "../../lib/modal";
import { HELP_TOPICS } from "../../lib/helpTopics";
import { pageZoom, UI_SCALE_EVENT } from "../../lib/uiScale";
import LayoutMenu from "./LayoutMenu";
import { OPEN_HELP_EVENT, OPEN_SETTINGS_EVENT, SECTION_LABEL, SETTINGS_SECTIONS, openKeys, openSettings, parseSettingsTarget } from "../../lib/settingsNav";
import { isPaletteOpen, keyLabel, runHandler, useKeymap, withKey } from "../../lib/keyStore";
import { JOURNAL_CHANGED, bridgeError, takeArgs, textArg, useBridgeCommand, useChanged } from "../../lib/mcpBridge";
import { errorText } from "../../lib/errorText";
import { useCommands, type Command } from "../../lib/commands";
import { useStore, type Activity } from "../../store";
import ReturnToLive from "../queue/ReturnToLive";
import { useAssistantStore } from "../../lib/assistant";
import { useVoiceStore, voiceApi } from "../../lib/voiceApi";
import type { JobKind } from "../../lib/api";
import en from "../../locales/en.json";
import MemoryPin from "./MemoryPin";
import { Tip } from "../Hint";
import WhatsNew from "../WhatsNew";
import DownloadsMark from "../models/DownloadsMark";
import ProjectChip from "../projects/ProjectChip";
import LazyPart from "../LazyPart";
import type { MonitorFocus } from "../ResourceMonitor";

const SettingsHost = lazy(() => import("../settings/SettingsHost"));

function VoiceMicPill() {
  const { t } = useTranslation();
  const status = useVoiceStore((s) => s.status);
  const refresh = useVoiceStore((s) => s.refresh);
  if (!status?.recording) return null;
  const mins = Math.floor(status.seconds / 60);
  const secs = String(status.seconds % 60).padStart(2, "0");
  return (
    <span role="status" className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--color-bad)] pl-2 pr-1 py-0.5 text-[11px] font-medium text-[var(--color-bad)]">
      <Mic size={12} className="animate-pulse" aria-hidden="true" />
      <span className="mono tabnum">{mins}:{secs}</span>
      <Tip text={t("voice.cancel")}>
        <button type="button" onClick={() => void voiceApi.cancel().finally(() => void refresh())}
          className="grid h-6 w-6 place-items-center rounded-full hover:bg-[var(--color-surface-2)]" aria-label={t("voice.cancel")}>
          <X size={12} aria-hidden="true" />
        </button>
      </Tip>
    </span>
  );
}

type SettingsRequest = {
  target: string;
  request: number;
  opener: HTMLElement | null;
  overNews: boolean;
};
type MonitorHandoff = { request: number; focus: MonitorFocus | null; scrollTop: number | undefined };

type SettingsFocusIntent = {
  request: number;
  dialog: HTMLDivElement | null;
  loadingDialog: HTMLDivElement | null;
  status: "pending" | "fulfilled" | "cancelled";
  initialFocus: Element | null;
  initialModal: HTMLElement | null;
  automaticFocus: HTMLElement | null;
  revealedPart: HTMLElement | null;
};

function SettingsLayer({ target, request, opener, overNews, getFocusIntent, onClose, restoreFocus }: SettingsRequest & {
  getFocusIntent: (request: number) => SettingsFocusIntent | null;
  onClose: () => void;
  restoreFocus: (opener: HTMLElement | null) => void;
}) {
  const { t } = useTranslation();
  const [dialog, setDialog] = useState<HTMLDivElement | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const monitorScope = useId();
  const handoffRef = useRef<MonitorHandoff | null>(null);
  const pendingOverNews = overNews && !dialog;
  const attachDialog = useCallback((nextDialog: HTMLDivElement | null) => {
    const pendingSlot = surface.current?.querySelector<HTMLElement>("[data-pending-monitor-slot]");
    if (nextDialog && pendingSlot) {
      const readings = pendingSlot.querySelector<HTMLElement>('[data-monitor-focus="readings"]');
      const chip = pendingSlot.querySelector('[data-monitor-focus="chip"]');
      const active = document.activeElement;
      handoffRef.current = {
        request: Number(pendingSlot.dataset.pendingMonitorSlot),
        focus: readings && active === readings ? "readings" : chip && active === chip ? "chip" : null,
        scrollTop: readings?.scrollTop,
      };
    }
    setDialog(nextDialog);
  }, []);
  useModalTab(surface, pendingOverNews);
  useEscapeLayer(onClose, pendingOverNews, true, surface);
  useSettingsAboveViewer(pendingOverNews);
  useLayoutEffect(() => {
    const loading = surface.current;
    const intent = getFocusIntent(request);
    if (!pendingOverNews || !loading || !intent) return;
    intent.loadingDialog = loading;
    if (intent.status === "pending" && !loading.contains(document.activeElement) && topModal(document) === loading) {
      close.current?.focus({ preventScroll: true });
    }
    return () => { intent.loadingDialog = null; };
  }, [getFocusIntent, pendingOverNews, request]);
  useLayoutEffect(() => {
    const intent = getFocusIntent(request);
    if (!dialog || !intent) return;
    const closeButton = dialog.querySelector<HTMLButtonElement>("[data-settings-close]");
    const slot = dialog.querySelector("[data-settings-monitor-slot]");
    const part = parseSettingsTarget(target, SETTINGS_SECTIONS)?.part;
    const partSelector = part ? `[data-settings-part="${CSS.escape(part)}"]` : null;
    const handoff = handoffRef.current;
    const monitorFocus = handoff?.request === request ? handoff.focus : null;
    if (intent.dialog && intent.dialog !== dialog && intent.status === "pending") intent.status = "cancelled";
    intent.dialog = dialog;
    let disposed = false;

    const update = () => {
      if (disposed || !dialog.isConnected) return;
      const readings = slot?.querySelector<HTMLElement>('[data-monitor-focus="readings"]');
      if (readings && handoff?.scrollTop !== undefined) {
        readings.scrollTop = handoff.scrollTop;
        handoff.scrollTop = undefined;
      }
      if (intent.status === "pending") {
        const focused = document.activeElement;
        const unclaimed = focused === document.body || focused === intent.automaticFocus ||
          (focused === intent.initialFocus && !dialog.contains(focused));
        const canFocus = topModal(document) === dialog && (unclaimed || (part && focused === intent.initialFocus));
        const partBlock = partSelector ? dialog.querySelector<HTMLElement>(partSelector) : null;
        const explicit = partBlock?.querySelector<HTMLElement>("input, select, textarea, button");
        if (!canFocus) {
          intent.status = "cancelled";
        } else {
          if (partBlock && partBlock !== intent.revealedPart && isVisibleLayerElement(partBlock)) {
            partBlock.scrollIntoView({ block: "center" });
            intent.revealedPart = partBlock;
          }
          if (explicit && !explicit.matches(":disabled, input[type=hidden]") && isVisibleLayerElement(explicit)) {
            intent.automaticFocus = explicit;
            explicit.focus({ preventScroll: true });
            if (document.activeElement === explicit && intent.status === "pending") intent.status = "fulfilled";
          } else {
            const monitor = monitorFocus ? slot?.querySelector<HTMLElement>(`[data-monitor-focus="${monitorFocus}"]`) : null;
            const fallback = monitor ?? closeButton;
            if (unclaimed && fallback && focused !== fallback) {
              intent.automaticFocus = fallback;
              fallback.focus({ preventScroll: true });
            }
            if (!part && (!monitorFocus || monitor) && document.activeElement === fallback &&
                intent.status === "pending") intent.status = "fulfilled";
          }
        }
      }
      if (handoff?.scrollTop === undefined && handoffRef.current === handoff) handoffRef.current = null;
      if (intent.status !== "pending" && handoff?.scrollTop === undefined) observer.disconnect();
    };
    // A requested control can mount disabled and become focusable after its data loads.
    const observer = new MutationObserver(update);
    observer.observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["disabled", "role", "aria-modal", "aria-hidden", "hidden", "inert", "class", "style"],
    });
    queueMicrotask(update);
    return () => {
      disposed = true;
      observer.disconnect();
    };
  }, [dialog, getFocusIntent, request, target]);
  useEffect(() => {
    if (overNews) return;
    const layer = surface.current;
    return () => {
      const focused = document.activeElement;
      if (layer?.isConnected || (focused !== document.body && !layer?.contains(focused))) return;
      restoreFocus(opener);
    };
  }, [opener, overNews, restoreFocus]);

  return (
    <div data-settings-monitor-scope={monitorScope}
      className={pendingOverNews ? "fixed inset-0 z-[68] grid place-items-center glass-scrim anim-fade" : undefined}>
      <div ref={surface} role={pendingOverNews ? "dialog" : undefined}
        aria-modal={pendingOverNews ? true : undefined} aria-label={pendingOverNews ? t("prefs.title") : undefined}
        className={pendingOverNews ? "w-[min(92vw,24rem)] rounded-xl glass-panel p-4" : undefined}>
        {pendingOverNews && <div className="flex items-center justify-between gap-2">
          <span className="font-semibold">{t("prefs.title")}</span>
          <button ref={close} type="button" data-settings-loading-close onClick={onClose} aria-label={t("lazy.close")}
            className="text-[var(--color-muted)] hover:text-[var(--color-text)]"><X size={16} /></button>
        </div>}
        <LazyPart floating={!overNews} onClose={overNews ? undefined : onClose}>
          <SettingsHost target={target} request={request} managePartFocus={false} onDialog={attachDialog} onClose={onClose} />
        </LazyPart>
        {pendingOverNews && <div data-resource-monitor-slot data-settings-monitor-slot data-pending-monitor-slot={request} className="mt-2 flex justify-end empty:hidden" />}
      </div>
    </div>
  );
}

// Keep each counter on the same grid as the number of digits increases.
// Only the visual line gets padding; the journal and accessible name stay plain.
function StableCounters({ text }: { text: string }) {
  return text.split(/(\d+)/).map((part, i) => i % 2
    ? <span key={i} className="header-counter">{part}</span>
    : part);
}

// The status line in the header: the app's current action, expanding on click into the full journal.
function StatusBar({ narrow }: { narrow: boolean }) {
  const { t } = useTranslation();
  const activities = useStore((s) => s.activities);
  const loadJournal = useStore((s) => s.loadJournal);
  const reload = useCallback(() => {
    loadJournal().catch((problem: unknown) => {
      useStore.setState((s) => ({ activities: [...s.activities, { t: Date.now(), text: t("status.journalFailed", { error: errorText(problem) }), kind: "error" }] }));
    });
  }, [loadJournal, t]);
  useEffect(reload, [reload]);
  useChanged(JOURNAL_CHANGED, reload);
  const words = (a: Activity) => {
    if (!a.verb) return a.text;
    const verb = a.verb in en.journal.verb ? t(`journal.verb.${a.verb as keyof typeof en.journal.verb}`) : a.verb;
    const kind = a.noun && a.noun in en.journal.kind ? t(`journal.kind.${a.noun as keyof typeof en.journal.kind}`) : (a.noun ?? "");
    return t("journal.line", { verb, kind, target: a.target ? ` ${t("journal.quoted", { name: a.target })}` : "" });
  };
  const progress = useStore((s) => s.progress);
  const firstRun = useStore((s) => s.stage === "setup");
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 2000);
    return () => window.clearInterval(tick);
  }, []);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);
  const [seen, setSeen] = useState(0);
  const look = () => { setSeen(Date.now()); useFrame.getState().markJournalSeen(); };
  useEffect(() => useFrame.subscribe((now, before) => {
    if (now.journalAsked === before.journalAsked) return;
    setOpen(true);
    setSeen(Date.now());
    useFrame.getState().markJournalSeen();
  }), []);
  const last = activities[activities.length - 1];
  const live = useStore((s) => s.live);
  const working = progress.pct != null || (!!progress.stage && !["", "done", "error"].includes(progress.stage));
  const busy = working || live !== null;
  const stageText = progress.stage in en.jobs.kind ? t(`jobs.kind.${progress.stage as JobKind}`) : t("status.working");
  const eta = (() => {
    const left = progress.eta;
    if (left == null) return "";
    return `${t("status.eta", { time: left >= 3600 ? `${Math.floor(left / 3600)}:${String(Math.floor((left % 3600) / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}` : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` })}`;
  })();
  const busyText = live?.text ?? `${progress.msg || stageText}${progress.pct != null ? ` · ${progress.pct}%` : ""}`;
  const counted = live ? live.left : working ? eta : null;
  // a finished step stays in the bar for a moment; an error stays until the log is opened
  const errored = !busy && last?.kind === "error" && last.t > seen;
  const recent = !!last && (errored || now - last.t < 10_000);
  const text = busy ? busyText : (recent && last ? words(last) : t(firstRun ? "status.setupNeeded" : "status.idle"));
  const description = [t("status.log") + ": " + text, counted].filter(Boolean).join(" · ");
  const fmt = (ms: number) => new Date(ms).toLocaleTimeString();
  return (
    <div className={`flex flex-1 justify-center ${narrow ? "min-w-12" : "relative min-w-10 px-1 md:px-3"}`}>
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{live?.said ?? text}</span>
      <button onClick={() => { setOpen((o) => !o); look(); }} title={busy ? description : t("status.log")} aria-label={description} aria-expanded={open}
        className="header-status tabnum inline-flex min-h-6 min-w-6 items-center justify-center gap-2 max-w-full px-2 py-1 rounded-md text-[12px] text-[var(--color-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-2)]"
        data-busy={busy} data-narrow={narrow}>
        <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full shrink-0 ${errored ? "bg-[var(--color-warn)]" : "bg-[var(--color-accent)]"}`} />
        {!narrow && <span className="header-phase min-w-0 truncate text-start">{busy ? <StableCounters text={text} /> : text}</span>}
        {busy && <span role="timer" aria-live="off" className="header-eta mono truncate text-[11px] text-[var(--color-accent)]">
          {counted && <StableCounters text={counted} />}
        </span>}
        <ChevronDown size={13} aria-hidden="true" className={`shrink-0 ${activities.length ? "" : "invisible"} ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div role="log" aria-label={t("status.log")} className={`absolute top-full mt-1 z-50 max-h-[60vh] overflow-y-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] shadow-xl p-1.5 ${narrow ? "inset-x-2" : "left-1/2 -translate-x-1/2 w-[min(560px,92vw)]"}`}>
            <div className="flex items-center justify-between px-2 py-1 mb-1 border-b border-[var(--color-border)]">
              <span className="text-[11px] uppercase tracking-wide text-[var(--color-muted)] inline-flex items-center gap-1.5"><ScrollText size={13} />{t("status.log")}</span>
              {activities.length > 0 && <button onClick={() => { useStore.getState().clearJournal().catch((problem: unknown) => useStore.setState((s) => ({ activities: [...s.activities, { t: Date.now(), text: errorText(problem), kind: "error" }] }))); }} className="text-[11px] text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors">{t("status.clear")}</button>}
            </div>
            {activities.length === 0 && <div className="text-[11px] text-[var(--color-muted)]/60 py-3 text-center">—</div>}
            {[...activities].reverse().map((a, i) => (
              <div key={i} className="flex items-start gap-2 px-2 py-1 text-[12px]">
                <span className="mono text-[10px] text-[var(--color-muted)]/70 tabnum shrink-0 mt-[3px]">{fmt(a.t)}</span>
                {a.kind === "agent"
                  ? <Bot size={12} aria-label={t("bridge.agent")} className="shrink-0 mt-[3px] text-[var(--color-accent)]" />
                  : <span className={`w-1.5 h-1.5 rounded-full shrink-0 mt-1.5 ${a.kind === "error" ? "bg-[var(--color-warn)]" : a.kind === "done" ? "bg-[var(--color-accent)]" : "bg-[var(--color-muted)]"}`} />}
                <span className={`leading-snug break-words min-w-0 ${a.kind === "error" ? "text-[var(--color-warn)]" : "text-[var(--color-text)]"}`}>{words(a)}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function MoreMenu({ items, onHelp, onSettings, trigger }: {
  items: HeaderItem[];
  onHelp: () => void;
  onSettings: () => void;
  trigger: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  useEscapeLayer(close, open, false);
  useEffect(() => {
    if (open) menu.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [open]);
  const actions: Partial<Record<HeaderItem, { icon: LucideIcon; label: string; run: () => void }>> = {
    news: { icon: Sparkles, label: t("news.title"), run: openNews },
    shortcuts: { icon: Keyboard, label: t("hotkeys.title"), run: openKeys },
    help: { icon: HelpCircle, label: t("frame.help.title"), run: onHelp },
    settings: { icon: Settings, label: t("prefs.title"), run: onSettings },
  };
  return (
    <div className="relative shrink-0" onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <button ref={trigger} type="button" onClick={() => setOpen((o) => !o)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          setOpen(true);
        }}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} aria-label={t("nav.more")} title={t("nav.more")}
        className="grid place-items-center w-9 h-9 rounded-lg text-[var(--color-text)] hover:bg-[var(--color-surface-2)]"><MoreVertical size={18} /></button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div ref={menu} id={menuId} role="menu" aria-label={t("nav.more")}
            onKeyDown={(event) => {
              const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
              const index = buttons.indexOf(event.target as HTMLButtonElement);
              let next: number;
              switch (event.key) {
                case "ArrowDown": next = (index + 1) % buttons.length; break;
                case "ArrowUp": next = (index - 1 + buttons.length) % buttons.length; break;
                case "Home": next = 0; break;
                case "End": next = buttons.length - 1; break;
                default: return;
              }
              event.preventDefault();
              buttons[next]?.focus({ preventScroll: true });
            }}
            className="absolute right-0 top-full mt-1 z-50 w-64 max-w-[calc(100vw-1rem)] rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] shadow-xl p-1.5">
            {items.map((item) => {
              const action = actions[item];
              if (!action) return null;
              const Icon = action.icon;
              return (
                <button key={item} type="button" role="menuitem" onClick={() => { close(); action.run(); }}
                  className="flex w-full items-center gap-3 px-3 py-3 rounded-md text-left text-[14px] text-[var(--color-text)] hover:bg-[var(--color-surface-2)]">
                  <Icon size={16} className="shrink-0 text-[var(--color-muted)]" />{action.label}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function watchLogoTheme(notify: () => void) {
  const system = window.matchMedia?.("(prefers-color-scheme: light)");
  window.addEventListener(THEME_EVENT, notify);
  system?.addEventListener?.("change", notify);
  return () => {
    window.removeEventListener(THEME_EVENT, notify);
    system?.removeEventListener?.("change", notify);
  };
}

function logoSource() {
  const theme = document.documentElement.dataset.theme;
  const light = theme === "light" || (theme === "system" && window.matchMedia?.("(prefers-color-scheme: light)").matches);
  return light ? "/art-logo-light.png" : "/art-logo-dark.png";
}

export default function TopBar() {
  const logo = useSyncExternalStore(watchLogoTheme, logoSource, () => "/art-logo-dark.png");
  const { t } = useTranslation();
  const ready = useStore((s) => s.stage === "ready");
  useKeymap();
  // The open settings: the target "section[:part]" and a request number, so asking for the same target again leads to it again.
  const [settings, setSettings] = useState<SettingsRequest | null>(null);
  const settingsIntent = useRef<SettingsFocusIntent | null>(null);
  const nextSettingsRequest = useRef(0);
  const getFocusIntent = useCallback((request: number) => {
    const intent = settingsIntent.current;
    return intent?.request === request ? intent : null;
  }, []);
  const [news, setNews] = useState<{ opener: HTMLElement | null; request: number } | null>(null);
  const overlay = settings ? "settings" : news ? "news" : null;
  const setOverlay = useStore((s) => s.setOverlay);
  useLayoutEffect(() => { setOverlay(overlay); }, [overlay, setOverlay]);
  useLayoutEffect(() => () => setOverlay(null), [setOverlay]);
  const openNewsFrom = useCallback((opener: HTMLElement | null) => {
    setNews((current) => current ? { ...current, request: current.request + 1 } : { opener, request: 1 });
  }, []);
  useEffect(() => onOpenNews(() => {
    const focused = document.activeElement;
    openNewsFrom(focused instanceof HTMLElement && focused !== document.body && !focused.closest('[aria-modal="true"]') ? focused : null);
  }), [openNewsFrom]);
  const openSettingsAt = useCallback((target: string) => {
    const previous = settingsIntent.current;
    if (previous?.status === "pending") previous.status = "cancelled";
    const focused = document.activeElement;
    const opener = focused instanceof HTMLElement && focused !== document.body ? focused : null;
    const overNews = useStore.getState().overlay === "news";
    const request = ++nextSettingsRequest.current;
    settingsIntent.current = {
      request, dialog: null, loadingDialog: null, status: "pending", initialFocus: focused,
      initialModal: topModal(document), automaticFocus: null, revealedPart: null,
    };
    setSettings((current) => current
      ? { ...current, target, request }
      : { target, request, opener, overNews });
  }, []);
  const closeSettings = () => {
    const intent = settingsIntent.current;
    if (intent?.status === "pending") intent.status = "cancelled";
    settingsIntent.current = null;
    setSettings(null);
  };
  useLayoutEffect(() => {
    const trackFocus = (event: FocusEvent) => {
      const intent = settingsIntent.current;
      const focused = event.target;
      if (intent?.status !== "pending" || !(focused instanceof HTMLElement) || focused === intent.automaticFocus) return;
      if (intent.loadingDialog?.contains(focused) && focused.matches("[data-settings-loading-close], [data-monitor-focus]")) {
        intent.automaticFocus = focused;
      } else {
        intent.status = "cancelled";
      }
    };
    document.addEventListener("focusin", trackFocus, true);
    return () => document.removeEventListener("focusin", trackFocus, true);
  }, []);
  const settingsRequest = settings?.request;
  useLayoutEffect(() => {
    if (settingsRequest === undefined) return;
    const checkCover = () => {
      const intent = settingsIntent.current;
      if (!intent || intent.request !== settingsRequest || intent.status !== "pending" || intent.dialog) {
        observer.disconnect();
        return;
      }
      const top = topModal(document);
      if (top && top !== intent.initialModal && top !== intent.loadingDialog && !top.contains(intent.initialFocus) &&
          !(top.closest("[data-settings-monitor-scope]") && top.querySelector("[data-settings-close]"))) {
        intent.status = "cancelled";
        observer.disconnect();
      }
    };
    const observer = new MutationObserver(checkCover);
    observer.observe(document.body, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ["aria-modal", "aria-hidden", "hidden", "inert", "class", "style"],
    });
    checkCover();
    return () => observer.disconnect();
  }, [settingsRequest]);
  const showHelp = () => useFrame.getState().openHelp();
  useEffect(() => {
    const open = (e: Event) => openSettingsAt((e as CustomEvent<string>).detail);
    const toggleHelp = () => useFrame.getState().toggleHelp();
    window.addEventListener(OPEN_SETTINGS_EVENT, open);
    window.addEventListener(OPEN_HELP_EVENT, toggleHelp);
    return () => {
      window.removeEventListener(OPEN_SETTINGS_EVENT, open);
      window.removeEventListener(OPEN_HELP_EVENT, toggleHelp);
    };
  }, [openSettingsAt]);
  // The header's own width, not the screen's: the interface scale narrows it as a smaller window does.
  const bar = useRef<HTMLElement>(null);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const restoreSettingsFocus = useCallback((opener: HTMLElement | null) => {
    const top = topModal(document);
    const target = [opener, settingsTrigger.current, moreTrigger.current].find((element) =>
      element && (!top || top.contains(element)) && !element.matches(":disabled") && isVisibleLayerElement(element));
    target?.focus({ preventScroll: true });
  }, []);
  const width = useFrame((s) => s.width);
  useEffect(() => {
    const element = bar.current;
    if (!element) return;
    const measure = () => useFrame.getState().setWidth(Math.round(element.getBoundingClientRect().width / pageZoom()));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    window.addEventListener(UI_SCALE_EVENT, measure);
    return () => {
      watch.disconnect();
      window.removeEventListener(UI_SCALE_EVENT, measure);
    };
  }, []);
  const level = headerLevel(width ?? COMPACT_BELOW);
  const narrow = level === "narrow";
  const wrapping = narrow || level === "tight";
  const more = inMenu(level);
  useBridgeCommand("open_settings", (args) => {
    takeArgs("ui_open_settings", args, ["section"]);
    const section = textArg("ui_open_settings", args, "section") ?? "models";
    if (!(SETTINGS_SECTIONS as readonly string[]).includes(section)) throw bridgeError("bad_value", { command: "ui_open_settings", field: "section", expected: SETTINGS_SECTIONS.join(", ") });
    openSettingsAt(section);
    return { open: "settings", section };
  });
  useBridgeCommand("open_help", (args) => { takeArgs("ui_open_help", args, []); showHelp(); return { open: "help" }; });
  const group = t("palette.groups.window");
  const hints = useFrame((s) => s.hints);
  const section = useStore((s) => s.section);
  const assistantOpen = useAssistantStore((s) => s.open);
  useCommands("topbar", [
    { id: "help", label: t("frame.help.title"), group, run: showHelp },
    ...HELP_TOPICS.map((topic): Command => ({ id: `help-${topic.id}`, label: `${t("frame.help.title")}: ${t(topic.title)}`, group, run: () => useFrame.getState().openHelp(topic.id) })),
    { id: "help-mode", label: t(hints ? "frame.hints.hide" : "frame.hints.show"), group, run: () => useFrame.getState().setHints(!hints) },
    { id: "accent-own", label: `${t("frame.accent.label")}: ${t("frame.accent.own")}`, group, run: () => setAccent(null) },
    ...SWATCHES.map((swatch): Command => ({ id: `accent-${swatch.id}`, label: `${t("frame.accent.label")}: ${t(`frame.accent.${swatch.id}`)}`, group, run: () => pickSwatch(swatch.token) })),
    ...SETTINGS_SECTIONS.map((section): Command => ({ id: section === "models" ? "settings" : `settings-${section}`, label: `${t("prefs.title")}: ${t(SECTION_LABEL[section][0])}`, group, run: () => openSettingsAt(section) })),
    ...([["storage", "media.storage"], ["metrics", "media.metrics"], ["semantic", "semanticReview.title"],
      ["preview", "prefs.preview.title"], ["gif", "prefs.preview.gif"], ["gallery", "library.gallery.settings"]] as const)
      .map(([part, label]): Command => ({
        id: `settings-library-${part}`, label: `${t("prefs.sections.library")}: ${t(label)}`, group, run: () => openSettings(`library:${part}`),
      })),
  ]);
  return (
    <header ref={bar} data-header-level={level}
      className={`relative flex shrink-0 items-center gap-2 px-3 md:gap-3 md:px-5 border-b border-[var(--color-border)] bg-[var(--color-surface)] ${wrapping ? "min-h-14 flex-wrap py-1" : "h-14"}`}>
      <span className="flex shrink-0 items-center gap-px">
        <img className="relative -top-px" src={logo} alt={t("app.name")} width={40} height={40} />
        {!wrapping && (
          <span className="inline-flex items-baseline gap-2.5">
            <span className="font-bold tracking-tight" aria-hidden="true">Studio</span>
            {placeOf(level, "version") && <span className="tabnum text-xs text-[var(--color-muted)]" title={t("app.name") + " v" + __APP_VERSION__}>v{__APP_VERSION__}</span>}
          </span>
        )}
      </span>
      {ready && <div className="min-w-0 max-w-full [&_.pj-chip]:min-w-0 [&_.pj-chip>svg]:shrink-0"><ProjectChip quiet /></div>}
      {ready && section === "create" && <div className={narrow ? "[&>div]:static [&_[role=menu]]:inset-x-2 [&_[role=menu]]:w-auto [&_[role=menu]]:max-w-72" : undefined}>
        <LayoutMenu hideSingle words={placeOf(level, "layouts") === "words"} />
      </div>}
      <StatusBar narrow={narrow} />
      {ready && section === "create" && <ReturnToLive narrow={narrow} />}
      {ready && <DownloadsMark />}
      {ready && <VoiceMicPill />}
      {ready && <MemoryPin />}
      <div className={`flex items-center gap-1.5 md:gap-2 shrink-0 ${narrow ? "ml-auto" : ""}`}>
        <div id="dock-slot" className="flex items-center gap-2 shrink-0" />
        {ready && (
          <Tip text={t("assistant.title")}>
            <button type="button" onClick={() => useAssistantStore.getState().toggle()} aria-label={t("assistant.title")} aria-pressed={assistantOpen}
              className={`inline-flex min-h-8 min-w-8 items-center justify-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors ${assistantOpen ? "border-[var(--color-accent)] text-[var(--color-accent)] bg-[color-mix(in_oklab,var(--color-accent)_12%,transparent)]" : "border-[var(--color-border)] text-[var(--color-muted)] hover:text-[var(--color-text)]"}`}>
              <Bot size={14} />{!wrapping && <span>{t("assistant.short")}</span>}
            </button>
          </Tip>
        )}
        {ready && (
          <Tip text={withKey(t("palette.title"), "palette")}>
            <button type="button" onClick={(event) => {
              if (!isPaletteOpen()) event.currentTarget.focus({ preventScroll: true });
              runHandler("palette");
            }} aria-label={t("palette.title")}
              className="inline-flex min-h-8 min-w-8 items-center justify-center gap-1.5 rounded-md border border-[var(--color-border)] px-2 py-1 text-[11px] text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors">
              <Search size={13} />{!wrapping && <kbd className="mono">{keyLabel("palette")}</kbd>}
            </button>
          </Tip>
        )}
        <WhatsNew showTrigger={placeOf(level, "news") !== "menu"} moreTrigger={moreTrigger}
          request={news?.request ?? 0} active={overlay === "news"} opener={news?.opener ?? null}
          onOpen={openNewsFrom} onClose={() => setNews(null)} />
        {placeOf(level, "shortcuts") === "icon" && (
          <Tip text={withKey(t("hotkeys.title"), "shortcuts")}>
            <button onClick={openKeys} aria-label={t("hotkeys.title")}
              className="p-1.5 rounded-md text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors"><Keyboard size={18} /></button>
          </Tip>
        )}
        {placeOf(level, "help") === "icon" && (
          <Tip text={withKey(t("frame.help.title"), "help")}>
            <button onClick={showHelp} aria-label={t("frame.help.title")}
              className="p-1.5 rounded-md text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors"><HelpCircle size={18} /></button>
          </Tip>
        )}
        {placeOf(level, "settings") === "icon" && (
          <Tip text={withKey(t("prefs.title"), "settings")}>
            <button ref={settingsTrigger} onClick={() => openSettingsAt("models")} aria-label={t("prefs.title")}
              className="p-1.5 rounded-md text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors"><Settings size={18} /></button>
          </Tip>
        )}
        {more.length > 0 && <MoreMenu items={more} onHelp={showHelp} onSettings={() => openSettingsAt("models")} trigger={moreTrigger} />}
      </div>
      {settings !== null && (
        <SettingsLayer {...settings} getFocusIntent={getFocusIntent} restoreFocus={restoreSettingsFocus} onClose={closeSettings} />
      )}
    </header>
  );
}
