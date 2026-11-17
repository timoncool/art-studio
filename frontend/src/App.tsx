import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { api, SELECTION_CHANGED, slot } from "./lib/api";
import { SETTINGS_CHANGED } from "./lib/mcpBridge";
import { useStore } from "./store";
import { SHORTCUTS } from "./lib/shortcuts";
import { hubChanged, setTelemetry, showsNow, useHubState, type HubView } from "./lib/studioHub";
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
import { useProjects } from "./components/projects/projectStore";
import LaunchWatch from "./components/create/LaunchWatch";
// the screens a start does not open are read when they are first shown
const LibraryScreen = lazy(() => import("./components/library/LibraryScreen"));
const ModelsScreen = lazy(() => import("./components/models/ModelsScreen"));
import Hotkeys from "./components/shell/Hotkeys";
import FirstRun from "./components/setup/FirstRun";
import { applyUiScale, scaleForKey, setUiScale, storedUiScale, UI_SCALE_EVENT } from "./lib/uiScale";

export default function App() {
  const { t, i18n } = useTranslation();
  const stage = useStore((s) => s.stage);
  const section = useStore((s) => s.section);
  const setStage = useStore((s) => s.setStage);
  // Anonymous statistics are on by default: the first-run checkbox decides on a first start, an install updated past it keeps the default until the box is cleared in Settings.
  const hub = useHubState(i18n.language);
  // The interface scale kept from the last session, and Ctrl with plus, minus, nought or the wheel to change it.
  useEffect(() => {
    let scale = storedUiScale();
    applyUiScale(scale);
    const change = (next: number | null) => {
      if (next === null || next === scale) return;
      scale = setUiScale(next);
    };
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const next = scaleForKey(event.key, scale);
      if (next === null) return;
      event.preventDefault();
      change(next);
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.deltaY === 0) return;
      event.preventDefault();
      change(scaleForKey(event.deltaY < 0 ? "+" : "-", scale));
    };
    const onScale = (event: Event) => { scale = (event as CustomEvent<number>).detail; };
    window.addEventListener("keydown", onKey);
    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener(UI_SCALE_EVENT, onScale);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener(UI_SCALE_EVENT, onScale);
    };
  }, []);
  useEffect(() => {
    const tel = hub?.telemetry;
    if (stage === "setup" || !tel || tel.acknowledged || tel.disabledByEnv) return;
    setTelemetry(tel.enabled, true).catch((e: Error) => console.warn("[hub] the statistics default was not saved:", e.message)).finally(hubChanged);
  }, [stage, hub?.telemetry.acknowledged]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [capText, setCapText] = useState("");
  const [capOffline, setCapOffline] = useState(false);
  useEffect(() => {
    if (stage !== "ready") return;
    const load = () => api.engineSettings().then((s) => {
      setCapText([slot(s.selection, "local_backend") ?? "auto", slot(s.selection, "run_mode") ?? "local"].join(" · "));
      setCapOffline(false);
    }).catch(() => setCapOffline(true));
    void load();
    window.addEventListener(SELECTION_CHANGED, load);
    window.addEventListener(SETTINGS_CHANGED, load);
    return () => {
      window.removeEventListener(SELECTION_CHANGED, load);
      window.removeEventListener(SETTINGS_CHANGED, load);
    };
  }, [stage]);
  // A network error (fetch rejected with TypeError) means no service on the port: the offline screen; an HTTP error means the service answered and leads to the window.
  useEffect(() => {
    api.setupStatus()
      .then((s) => setStage(s.ready ? "ready" : "setup"))
      .catch((e: unknown) => setStage(e instanceof TypeError ? "offline" : "ready"));
  }, [setStage]);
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
      {stage === "boot" && <div className="flex-1 grid place-items-center"><Loader2 size={22} className="animate-spin text-[var(--color-muted)]" /></div>}
      {stage === "offline" && <ServerOffline />}
      {stage === "setup" && <FirstRun />}
      {stage === "ready" && (
        <div className="flex-1 min-h-0 flex">
          <Rail />
          <main data-section={section} className="flex-1 min-w-0 min-h-0 flex flex-col">
            <ProjectBars />
            {section === "home" ? <HomeScreen /> : section === "create" ? <CreateScreen /> : section === "library" || section === "models" ? (
              <Suspense fallback={<div className="flex-1 grid place-items-center"><Loader2 size={22} className="animate-spin text-[var(--color-muted)]" /></div>}>
                {section === "library" ? <LibraryScreen /> : <ModelsScreen />}
              </Suspense>
            ) : (
              <div className="flex-1 grid place-items-center text-center text-[var(--color-muted)]">
                <div>
                  <div className="text-base font-semibold text-[var(--color-text)]">{t(`rail.${section}`)}</div>
                  <div className="mt-1 text-sm">{t("rail.soon")}</div>
                </div>
              </div>
            )}
          </main>
        </div>
      )}
      <footer className="mono h-6 px-4 flex items-center gap-2 text-[10px] text-[var(--color-muted)] border-t border-[var(--color-border)] bg-[var(--color-surface)] overflow-hidden">
        <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-accent)] shrink-0" /><span className="truncate" title={capOffline ? t("status.backendOffline") : capText}>{capOffline ? t("status.backendOffline") : capText}</span>
        <span className="flex-1" />
        {stage === "ready" && statusKeys && (
          <span className="hidden md:inline whitespace-nowrap">
            {statusKeys.map((hint, at) => (
              <span key={at}>{at > 0 && " · "}{hint.keys && <><b className="font-normal text-[var(--color-text)]">{hint.keys}</b> </>}{hint.label}</span>
            ))}
          </span>
        )}
        {stage === "ready" && !statusKeys && (
          <span className="hidden md:inline whitespace-nowrap">
            {section === "create" && <><b className="font-normal text-[var(--color-text)]">{SHORTCUTS.create}</b> {t("statusline.create")} · </>}
            <b className="font-normal text-[var(--color-text)]">{SHORTCUTS.palette}</b> {t("statusline.palette")} · <b className="font-normal text-[var(--color-text)]">{SHORTCUTS.help}</b> {t("statusline.help")}
          </span>
        )}
      </footer>
      <BridgeHost />
      <LaunchWatch />
      <Hotkeys />
      {stage === "ready" && <ResourceMonitor />}
    </div>
  );
}
