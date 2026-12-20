import { lazy, useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { BarChart3, Boxes, Cloud, Cpu, Gauge, Globe, Info, Keyboard, Languages, Library, Mic, Plug, ScanEye, X, type LucideIcon } from "lucide-react";
import { parseSettingsTarget, SECTION_LABEL, type SettingsSection } from "../../lib/settingsNav";
import { LocalEscapeScope, useEscapeLayer } from "../../lib/escape";
import { useSettingsAboveViewer } from "../../lib/modal";
import { useModalTab } from "../../lib/modalTab";
import { dropUnsaved, hasUnsaved } from "../../lib/unsaved";
import ConfirmDialog from "../ConfirmDialog";
import DiagnosticsPanel from "./DiagnosticsPanel";
import EnginesSection from "./EnginesSection";
import RunJournal from "./RunJournal";
import LibrarySettings from "./PreviewSettings";
import DetectorSettings from "./DetectorSettings";
import InterfaceSection from "./InterfaceSection";
const KeysSection = lazy(() => import("./KeysSection"));
import AboutSection from "./AboutSection";
import LazyPart from "../LazyPart";
import PrivacySection from "./PrivacySection";
import VoiceSettings from "../voice/VoiceSettings";

// Sections whose content the settings window receives from its caller: those components live next to their own state (models, cloud, network). agent appears when its panel is passed.
export type SettingsPanes = { models: ReactNode; cloud: ReactNode; network: ReactNode; agent?: ReactNode };

const SECTIONS: { id: SettingsSection; icon: LucideIcon }[] = [
  { id: "models", icon: Boxes },
  { id: "engines", icon: Cpu },
  { id: "cloud", icon: Cloud },
  { id: "network", icon: Globe },
  { id: "library", icon: Library },
  { id: "detectors", icon: ScanEye },
  { id: "voice", icon: Mic },
  { id: "interface", icon: Languages },
  { id: "keys", icon: Keyboard },
  { id: "agent", icon: Plug },
  { id: "privacy", icon: BarChart3 },
  { id: "quality", icon: Gauge },
  { id: "about", icon: Info },
];

const LABEL = SECTION_LABEL;

// Settings by section: navigation on the left (a row of chips on a narrow window), the header of the active section; Escape and a click on the backdrop close. target is "section" or "section:part"; a part is a block with data-settings-part that the window scrolls to and focuses. request changes with every new ask to open a target, even the same one.
export default function SettingsModal({ target, request, panes, managePartFocus = true, onDialog, onClose: closeNow }: {
  target: string;
  request: number;
  panes: SettingsPanes;
  managePartFocus?: boolean;
  onDialog?: (dialog: HTMLDivElement | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  // what leaves the settings or their section asks first while an edit is not saved
  const [asking, setAsking] = useState<(() => void) | null>(null);
  const guarded = (go: () => void) => { if (hasUnsaved()) setAsking(() => go); else go(); };
  const onClose = () => guarded(() => { dropUnsaved(); closeNow(); });
  const available = SECTIONS.filter((s) => s.id !== "agent" || panes.agent !== undefined);
  const ids = available.map((s) => s.id);
  const initial = parseSettingsTarget(target, ids);
  const [section, setSection] = useState<SettingsSection>(initial?.section ?? "models");
  const [focus, setFocus] = useState<{ part: string } | null>(initial?.part ? { part: initial.part } : null);
  const [seenRequest, setSeenRequest] = useState(request);
  const body = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const attachDialog = useCallback((dialog: HTMLDivElement | null) => {
    dialogRef.current = dialog;
    onDialog?.(dialog);
  }, [onDialog]);
  const titleId = useId();

  if (request !== seenRequest) {
    setSeenRequest(request);
    const next = parseSettingsTarget(target, ids);
    if (next) { setSection(next.section); setFocus(next.part ? { part: next.part } : null); }
  }

  useEscapeLayer(onClose, true, true, dialogRef);
  useModalTab(dialogRef, !asking);
  useSettingsAboveViewer();

  // A section may be drawn later (it waits for the server): wait for the block to appear, not for one frame.
  useEffect(() => {
    const root = body.current;
    if (!managePartFocus || !focus || !root) return;
    const reveal = () => {
      const el = root.querySelector<HTMLElement>(`[data-settings-part="${focus.part}"]`);
      if (!el) return false;
      el.scrollIntoView({ block: "center" });
      el.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
      return true;
    };
    if (reveal()) return;
    const watch = new MutationObserver(() => { if (reveal()) watch.disconnect(); });
    watch.observe(root, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [focus, managePartFocus, section]);

  useEffect(() => {
    if (!focus && body.current) body.current.scrollTop = 0;
  }, [section, focus]);

  const choose = (id: SettingsSection) => guarded(() => { dropUnsaved(); setSection(id); setFocus(null); });
  const [label, hint] = LABEL[section];

  return (
    <div className="fixed inset-0 z-[68] grid place-items-center glass-scrim anim-fade" onClick={onClose}>
      <div ref={attachDialog} role="dialog" aria-modal="true" aria-labelledby={titleId}
        tabIndex={-1}
        className="w-[min(94vw,900px)] h-[min(88vh,760px)] flex rounded-xl glass-panel anim-pop overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <nav aria-label={t("prefs.title")} className="hidden sm:flex w-56 shrink-0 flex-col gap-0.5 border-r border-[var(--color-border)] p-3 overflow-y-auto">
          <h2 className="px-2 pt-1 pb-2 font-semibold">{t("prefs.title")}</h2>
          {available.map(({ id, icon: Icon }) => (
            <button key={id} type="button" onClick={() => choose(id)} aria-current={section === id ? "page" : undefined} title={t(LABEL[id][1])}
              className={`${["library", "interface", "privacy"].includes(id) ? "mt-2" : ""} flex w-full items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors ${section === id ? "bg-[var(--color-surface-2)] text-[var(--color-text)] shadow-[inset_2px_0_0_var(--color-accent)]" : "text-[var(--color-muted)] hover:bg-[var(--color-surface-2)]/60 hover:text-[var(--color-text)]"}`}>
              <Icon size={15} className={`mt-0.5 shrink-0 ${section === id ? "text-[var(--color-accent)]" : ""}`} />
              <span className="min-w-0 text-[13px] font-medium">{t(LABEL[id][0])}</span>
            </button>
          ))}
        </nav>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between gap-3 border-b border-[var(--color-border)] px-5 py-3.5">
            <div className="min-w-0">
              <h3 id={titleId} className="truncate font-semibold">{t(label)}</h3>
              <p className="text-[11px] text-[var(--color-muted)]">{t(hint)}</p>
            </div>
            <button type="button" data-settings-close onClick={onClose} aria-label={t("prefs.close")} title={t("prefs.close")}
              className="shrink-0 p-1.5 rounded-md text-[var(--color-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-2)] transition-colors"><X size={16} /></button>
          </div>

          <div className="flex gap-1 overflow-x-auto border-b border-[var(--color-border)] px-3 py-2 sm:hidden">
            {available.map(({ id }) => (
              <button key={id} type="button" onClick={() => choose(id)} aria-current={section === id ? "page" : undefined}
                className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-medium border ${section === id ? "border-[var(--color-accent)] text-[var(--color-text)] bg-[var(--color-surface-2)]" : "border-[var(--color-border)] text-[var(--color-muted)]"}`}>
                {t(LABEL[id][0])}
              </button>
            ))}
          </div>

          <div ref={body} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <LocalEscapeScope.Provider value={dialogRef}>
              {section === "models" && panes.models}
              {section === "cloud" && panes.cloud}
              {section === "network" && panes.network}
              {section === "engines" && <EnginesSection />}
              {section === "interface" && <InterfaceSection />}
              {section === "library" && <LibrarySettings />}
              {section === "detectors" && <div className="max-w-2xl space-y-3"><DetectorSettings /></div>}
              {section === "voice" && <VoiceSettings />}
              {section === "keys" && <LazyPart><KeysSection /></LazyPart>}
              {section === "agent" && panes.agent}
              {section === "privacy" && <PrivacySection />}
              {section === "quality" && <><DiagnosticsPanel /><RunJournal /></>}
              {section === "about" && <AboutSection />}
            </LocalEscapeScope.Provider>
          </div>

          <div data-resource-monitor-slot data-settings-monitor-slot className="flex justify-end border-t border-[var(--color-border)] px-5 py-3">
            <button type="button" onClick={onClose}
              className="px-5 py-1.5 rounded-lg bg-[var(--color-accent-fill)] text-[var(--color-on-accent)] text-[13px] font-semibold hover:brightness-105 transition">
              {t("prefs.done")}
            </button>
          </div>
        </div>
      </div>
      {asking && (
        <ConfirmDialog title={t("shell.unsaved.title")} message={t("shell.unsaved.message")} confirmLabel={t("shell.unsaved.leave")} danger
          onConfirm={() => { const go = asking; setAsking(null); go(); }} onCancel={() => setAsking(null)} />
      )}
    </div>
  );
}
