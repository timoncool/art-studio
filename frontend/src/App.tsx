import { lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, RefreshCw } from "lucide-react";
import { api, SetupError } from "./lib/api";
import { followTheme } from "./lib/accent";
import { applyHints, followReturnToTask, useFrame } from "./lib/frame";
import { useStore } from "./store";
import { useAssistantStore } from "./lib/assistant";
import KeysChip from "./components/shell/KeysChip";
import StatusChips from "./components/shell/StatusChips";
import UndoHost from "./components/shell/UndoHost";
import { useFramePanels } from "./components/shell/framePanels";
import { hubChanged, showsNow, useHubState, type HubView } from "./lib/studioHub";
import { HubBars } from "./components/HubBars";
import HubPopup from "./components/HubPopup";
import ServerOffline from "./components/ServerOffline";
import ResourceMonitor from "./components/ResourceMonitor";
import BridgeHost from "./components/BridgeHost";
import TopBar from "./components/shell/TopBar";
import Rail from "./components/shell/Rail";
import CreateScreen from "./components/create/CreateScreen";
import HomeScreen from "./components/home/HomeScreen";
import ProjectBars from "./components/projects/ProjectBars";
import ProjectsPage from "./components/projects/ProjectsPage";
import { useProjects } from "./components/projects/projectStore";
import LaunchWatch from "./components/create/LaunchWatch";
import LazyPart from "./components/LazyPart";
import QueueMark from "./components/queue/QueueMark";
import QueueWatch from "./components/queue/QueueWatch";
import Hotkeys from "./components/shell/Hotkeys";
import LaunchGuard from "./components/shell/LaunchGuard";
import ServiceWatch from "./components/shell/ServiceWatch";
import ShellNotices from "./components/shell/ShellNotices";
import GettingStarted from "./components/shell/GettingStarted";
import FirstRunCommands from "./components/shell/FirstRunCommands";
import { Problem } from "./components/shell/Problem";
import { listenForCanvasClose, liveCanvasStroke, type CanvasCloseBlock } from "./components/canvas/canvasCloseGuard";
import { useCanvas } from "./components/canvas/canvasStore";
import { stageOf } from "./lib/firstRunStage";
import { bindKeyAction, pressed } from "./lib/keyStore";
import { modalOpen } from "./lib/modal";
import { applyUiScale, scaleForKey, setUiScale, storedUiScale, UI_SCALE_EVENT } from "./lib/uiScale";

const FirstRun = lazy(() => import("./components/setup/FirstRun"));
const LibraryScreen = lazy(() => import("./components/library/LibraryScreen"));
const PipelineIndex = lazy(() => import("./components/scenarios/PipelineIndex"));
const PluginsScreen = lazy(() => import("./components/plugins/PluginsScreen"));
const ModelsScreen = lazy(() => import("./components/models/ModelsScreen"));
const QueueScreen = lazy(() => import("./components/queue/QueueScreen"));
const HelpPanel = lazy(() => import("./components/shell/HelpPanel"));
const AssistantPanel = lazy(() => import("./components/AssistantPanel"));

const closeMessage = {
  stroke: "canvas.windowCloseStroke",
  pending: "canvas.windowClosePending",
  save: "canvas.windowCloseSave",
  timeout: "canvas.windowCloseTimeout",
} as const;

export default function App() {
  const helpOpen = useFrame((s) => s.helpOpen);
  const helpShell = useRef<HTMLDivElement>(null);
  const helpOpener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => useFrame.subscribe((next, previous) => {
    const active = document.activeElement;
    if (next.helpFocus && !previous.helpFocus && active instanceof HTMLElement &&
      active !== document.body && !active.closest("[data-help-panel]")) {
      helpOpener.current = active;
    }
  }), []);
  useLayoutEffect(() => {
    if (helpOpen) return;
    const opener = helpOpener.current;
    helpOpener.current = null;
    if (!opener?.isConnected || opener.closest('[hidden], [inert], [aria-hidden="true"], :disabled') || modalOpen()) return;
    if (document.activeElement !== document.body || getComputedStyle(opener).visibility === "hidden") return;
    if (opener.checkVisibility?.({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }) === false) return;
    opener.focus({ preventScroll: true });
  }, [helpOpen]);
  const { t, i18n } = useTranslation();
  const stage = useStore((s) => s.stage);
  const section = useStore((s) => s.section);
  const projectsPage = useProjects((s) => s.page);
  const discussionId = useAssistantStore(s => s.discussion?.id);
  const assistantOpen = useAssistantStore((s) => s.open);
  const setStage = useStore((s) => s.setStage);
  const hub = useHubState(i18n.language);
  const [closeBlock, setCloseBlock] = useState<CanvasCloseBlock | null>(null);
  useEffect(() => listenForCanvasClose(useCanvas.getState, (block) => {
    setCloseBlock(block);
    if (!block?.key || useStore.getState().stage !== "ready") return;
    const canvas = useCanvas.getState();
    if (canvas.opening || !canvas.tabs[block.key] || Object.values(canvas.tabs).some(liveCanvasStroke)) return;
    useProjects.getState().set({ page: false });
    useStore.getState().setSection("create");
    canvas.focus(block.key);
  }), []);
  // The interface scale kept from the last session, and Ctrl with plus, minus, nought or the wheel to change it.
  useEffect(() => {
    let scale = storedUiScale();
    applyUiScale(scale);
    const change = (next: number | null) => {
      if (next === null || next === scale) return;
      scale = setUiScale(next);
    };
    const unbind = [
      bindKeyAction("scale-up", () => change(scaleForKey("+", scale))),
      bindKeyAction("scale-down", () => change(scaleForKey("-", scale))),
      bindKeyAction("scale-reset", () => change(scaleForKey("0", scale))),
    ];
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.deltaY === 0) return;
      event.preventDefault();
      change(scaleForKey(event.deltaY < 0 ? "+" : "-", scale));
    };
    const onScale = (event: Event) => { scale = (event as CustomEvent<number>).detail; };
    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener(UI_SCALE_EVENT, onScale);
    return () => {
      unbind.forEach((off) => off());
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener(UI_SCALE_EVENT, onScale);
    };
  }, []);
  useFramePanels();
  useEffect(() => {
    applyHints(useFrame.getState().hints);
    const stopReturn = followReturnToTask((place) => useStore.getState().setSection(place));
    const stopTheme = followTheme();
    return () => {
      stopReturn();
      stopTheme();
    };
  }, []);
  // A network error (fetch rejected with TypeError) means no service on the port: the offline screen; an HTTP error means the service answered and leads to the window.
  const [setupError, setSetupError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [serviceLost, setServiceLost] = useState(false);
  const loseService = useCallback(() => setServiceLost(true), []);
  const recoverService = useCallback(() => setServiceLost(false), []);
  useLayoutEffect(() => {
    const isolateKeyboard = (event: KeyboardEvent) => {
      if (!document.querySelector("dialog[data-service-offline][open]")) return;
      event.stopImmediatePropagation();
      const nativeNavigation = (event.key === "Tab" || event.key === "Enter")
        && !event.ctrlKey && !event.metaKey && !event.altKey;
      if (event.key === "Escape" || (!nativeNavigation && pressed(event, "projects"))) {
        event.preventDefault();
      }
    };
    // A keyup can end a hold that started before the dialog opened.
    window.addEventListener("keydown", isolateKeyboard, true);
    return () => window.removeEventListener("keydown", isolateKeyboard, true);
  }, []);
  useEffect(() => {
    api.setupStatus()
      .then((s) => {
        const unread = s.firstRun.error;
        setSetupError(unread ? `${unread.detail} (${unread.code})` : null);
        setStage(unread ? "failed" : stageOf(s));
      })
      .catch((e: unknown) => {
        if (e instanceof TypeError) { setStage("offline"); return; }
        setSetupError(e instanceof SetupError ? `${e.detail} (${e.code})` : e instanceof Error ? e.message : String(e));
        setStage("failed");
      });
  }, [setStage, attempt]);
  // the project of the last session opens again; one that does not open leads to Home once, with the reason
  useEffect(() => {
    if (stage === "ready") void useProjects.getState().boot();
  }, [stage]);
  // the hub's sections: the open window names its own, else the section maps to one of the hub's
  const overlay = useStore((s) => s.overlay);
  const statusKeys = useStore((s) => s.statusKeys);
  const progress = useStore((s) => s.progress);
  const view: HubView = overlay ?? (section === "create" ? "create" : section === "library" ? "library" : "tools");
  const busy = progress.pct != null || (!!progress.stage && !["", "done", "error"].includes(progress.stage));
  const ready = stage === "ready";
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!ready) return;
    const readyAt = Date.now();
    const tick = window.setInterval(() => setElapsed(Math.floor((Date.now() - readyAt) / 1000)), 1000);
    return () => window.clearInterval(tick);
  }, [ready]);
  const [popupClosed, setPopupClosed] = useState<Set<string>>(() => new Set());
  // a popup waits while something is being made
  const popup = ready && hub && !busy
    ? hub.items.find((item) => item.kind === "popup" && !popupClosed.has(item.id) && showsNow(item, elapsed, view))
    : undefined;
  const closePopup = (id: string) => {
    setPopupClosed((previous) => new Set(previous).add(id));
    hubChanged();
  };
  return (
    <div className="h-full flex flex-col">
      {hub && stage !== "setup" && <HubBars items={hub.items} view={view} />}
      {popup && <HubPopup item={popup} onClose={() => closePopup(popup.id)} />}
      <TopBar />
      {stage === "ready" && <ShellNotices />}
      <ResourceMonitor />
      <div ref={helpShell} data-help-shell className="flex-1 min-h-0 flex">
        {stage === "ready" ? (
          <>
            <Rail />
            <main data-help-workspace data-section={section} className="flex-1 min-w-0 min-h-0 flex flex-col">
              <ProjectBars />
              <GettingStarted />
              {projectsPage ? <ProjectsPage /> : section === "home" ? <HomeScreen /> : section === "create" ? <CreateScreen /> : section === "library" ? <LazyPart><LibraryScreen /></LazyPart> : section === "models" ? <LazyPart><ModelsScreen /></LazyPart> : section === "queue" ? <LazyPart><QueueScreen /></LazyPart> : section === "scenarios" ? <LazyPart><PipelineIndex /></LazyPart> : section === "plugins" ? <LazyPart><PluginsScreen /></LazyPart> : (
                <div className="flex-1 grid place-items-center text-center text-[var(--color-muted)]">
                  <div>
                    <div className="text-base font-semibold text-[var(--color-text)]">{t(`rail.${section}`)}</div>
                    <div className="mt-1 text-sm">{t("rail.soon")}</div>
                  </div>
                </div>
              )}
            </main>
          </>
        ) : (
          <div className="flex-1 min-w-0 min-h-0 flex flex-col">
            {stage === "boot" && <div className="flex-1 grid place-items-center"><Loader2 size={22} className="animate-spin text-[var(--color-muted)]" /></div>}
            {stage === "offline" && <ServerOffline />}
            {stage === "failed" && (
              <div className="flex-1 grid place-items-center px-6 py-10">
                <div role="alert" className="w-full max-w-md text-center space-y-3 break-words">
                  <p className="text-[14px]">{t("setupStatus.failed", { error: setupError ?? "" })}</p>
                  <button type="button" onClick={() => { setStage("boot"); setAttempt((n) => n + 1); }} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[var(--color-border)] text-sm hover:border-[var(--color-accent)]">
                    <RefreshCw size={14} />{t("setupStatus.retry")}
                  </button>
                </div>
              </div>
            )}
            {stage === "setup" && (
              <LazyPart>
                <FirstRun />
              </LazyPart>
            )}
          </div>
        )}
        {ready && assistantOpen && (
          <LazyPart floating onClose={() => useAssistantStore.getState().setOpen(false)}>
            <AssistantPanel key={discussionId} onClose={() => useAssistantStore.getState().setOpen(false)} />
          </LazyPart>
        )}
        {helpOpen && (
          <LazyPart floating onClose={() => useFrame.getState().closeHelp()}>
            <HelpPanel shell={helpShell} workspaceKey={ready ? section : stage} />
          </LazyPart>
        )}
      </div>
      <footer className="mono h-7 shrink-0 px-4 flex items-center gap-2 text-[10px] text-[var(--color-muted)] border-t border-[var(--color-border)] bg-[var(--color-surface)] overflow-hidden">
        <StatusChips ready={ready} />
        <span className="flex-1" />
        {stage === "ready" && <QueueMark />}
        {stage === "ready" && statusKeys && (
          <span className="hidden md:inline whitespace-nowrap">
            {statusKeys.map((hint, at) => (
              <span key={at}>{at > 0 && " · "}{hint.keys && <><b className="font-normal text-[var(--color-text)]">{hint.keys}</b> </>}{hint.label}</span>
            ))}
          </span>
        )}
        {stage === "ready" && !statusKeys && (
          <span className="hidden md:inline whitespace-nowrap"><KeysChip /></span>
        )}
      </footer>
      <BridgeHost />
      <UndoHost />
      <LaunchGuard />
      {!serviceLost && <ServiceWatch onLost={loseService} />}
      <LaunchWatch />
      {stage === "ready" && <QueueWatch />}
      <Hotkeys />
      <FirstRunCommands />
      {closeBlock && <Problem className="fixed inset-x-4 bottom-10 z-[85] mx-auto max-w-lg bg-[var(--color-overlay)] shadow-xl"
        problem={{ text: t(closeMessage[closeBlock.reason]), code: closeBlock.code ?? null }}
        actions={[{ label: t("a11y.close"), run: () => setCloseBlock(null) }]} />}
      {serviceLost && <ServerOffline onReconnect={recoverService} />}
    </div>
  );
}
