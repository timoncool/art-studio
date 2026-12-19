import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Loader2 } from "lucide-react";
import { art } from "../../lib/art";
import { getCoded, sendCoded } from "../../lib/api";
import { errorText } from "../../lib/errorText";
import { useEscapeLayer } from "../../lib/escape";
import { THEME_EVENT } from "../../lib/theme";
import { currentProjectVersion } from "../projects/current";
import { forgetEditorSource, rememberEditorSource } from "./editorReload";
import { useEditor } from "./editorStore";
import { topModal } from "../../lib/modal";
import { useModalTab } from "../../lib/modalTab";
import ConfirmDialog from "../ConfirmDialog";
import "./editor.css";

const LANGUAGES = new Set(["ar", "de", "el", "en", "es", "fr", "it", "ja", "ko", "lt", "nl", "pt", "ru", "tr", "uk", "zh"]);

/** What the service says about the editor it holds on disk. */
type EditorStatus = { installed: boolean; version?: string; update?: string; bytes?: number; missing?: string[] };

type Phase =
  | { kind: "checking" }
  | { kind: "missing" }
  | { kind: "offer"; version: string; update: string }
  | { kind: "installing" }
  | { kind: "ready"; version?: string }
  | { kind: "error"; detail: string; again: "status" | "install" };

let pendingInstall: Promise<string | undefined> | null = null;

/** One download at a time: a second click, a reopened window or another picture waits on the same request. */
function installEditor(): Promise<string | undefined> {
  pendingInstall ??= sendCoded<EditorStatus>("POST", "/editor/install")
    .then((answer) => {
      if (answer?.installed !== true) throw new Error("editor_install_incomplete");
      return answer.version;
    })
    .finally(() => { pendingInstall = null; });
  return pendingInstall;
}

type MiniPaintWindow = Window & {
  State?: { action_history: unknown[]; action_history_index: number };
  AppConfig?: { WIDTH: number; HEIGHT: number };
  Layers?: {
    convert_layers_to_canvas: (context: CanvasRenderingContext2D) => void;
    insert: (layer: Record<string, unknown>) => Promise<unknown>;
  };
};

function isLight(): boolean {
  const theme = document.documentElement.dataset.theme;
  return theme === "light" || (theme === "system" && window.matchMedia("(prefers-color-scheme: light)").matches);
}

/** Our studio palette written into miniPaint's own theme variables. */
function studioThemeStyle(): string {
  const root = getComputedStyle(document.documentElement);
  const v = (name: string) => root.getPropertyValue(name).trim();
  const bg = v("--color-bg"), surface = v("--color-surface"), surface2 = v("--color-surface-2"), overlay = v("--color-overlay");
  const border = v("--color-border"), text = v("--color-text"), muted = v("--color-muted");
  const accent = v("--color-accent"), accentFill = v("--color-accent-fill"), accent2 = v("--color-accent-2");
  const radius = getComputedStyle(document.querySelector(".ed-back") ?? document.documentElement).borderRadius;
  const vars = (dark: boolean) => `
    --background: ${bg};
    --text-color: ${text};
    --text-color-muted: ${muted};
    --link-color: ${accent2};
    --section-background-color: ${surface};
    --area-background-color: ${bg};
    --block-background-color: ${surface};
    --header-background-color: ${surface2};
    --button-background-color: ${surface2};
    --button-background-color-hover: ${overlay};
    --button-background-color-active: ${accentFill};
    --button-text-color-active: ${v("--color-on-accent")};
    --button-shadow-color: ${v("--scrim")};
    --button-toggle-background-color: ${overlay};
    --button-toggle-background-color-hover: ${overlay};
    --input-background-color: ${bg};
    --input-background-color-hover: ${surface2};
    --input-text-color: ${text};
    --input-border-color: ${border};
    --input-border-color-active: ${accent};
    --input-group-border-color: ${border};
    --menu-background-color: ${surface};
    --menu-text-color: ${text};
    --menu-icons-filter: ${dark ? "invert(1)" : "none"};
    --menu-icons-filter-active: ${dark ? "none" : "invert(1)"};
    --background-color-active: ${accentFill};
    --background-color-hover: ${overlay};
    --text-color-active: ${v("--color-on-accent")};
    --border-color: ${border};
    --scrollbar-track-color: ${surface};
    --scrollbar-thumb-color: ${border};
    --button-border-radius: ${radius};
    --input-border-radius: ${radius};
  `;
  return `body.theme-dark { ${vars(true)} } body.theme-light { ${vars(false)} }`;
}

function paintTheme(win: MiniPaintWindow): void {
  const doc = win.document;
  let style = doc.getElementById("studio-theme");
  if (!style) {
    style = doc.createElement("style");
    style.id = "studio-theme";
    doc.head.append(style);
  }
  style.textContent = studioThemeStyle();
  const body = doc.body;
  body.classList.remove("theme-dark", "theme-light", "theme-green");
  body.classList.add(isLight() ? "theme-light" : "theme-dark");
}

async function insertPicture(win: MiniPaintWindow, work: string, name: string, current: () => boolean): Promise<void> {
  const response = await fetch(art.fileUrl(work));
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const blob = await response.blob();
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(blob);
  });
  if (!current()) return;
  const img = win.document.createElement("img");
  img.src = dataUrl;
  await (img.decode ? img.decode() : new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("image failed"));
  }));
  if (!current()) return;
  await win.Layers!.insert({
    name, type: "image", data: img,
    width: img.naturalWidth, height: img.naturalHeight,
    width_original: img.naturalWidth, height_original: img.naturalHeight,
  });
}

function lastEdit(win: MiniPaintWindow | null) {
  const state = win?.State;
  return state && state.action_history_index > 0 ? state.action_history[state.action_history_index - 1] : null;
}

async function downloadCopy(win: MiniPaintWindow, work: string) {
  const canvas = win.document.createElement("canvas");
  const config = win.AppConfig;
  if (!config?.WIDTH || !config.HEIGHT || !win.Layers) throw new Error("editor_not_ready");
  canvas.width = config.WIDTH;
  canvas.height = config.HEIGHT;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas_unavailable");
  win.Layers.convert_layers_to_canvas(context);
  const png = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("png_encode_failed")), "image/png");
  });
  const url = URL.createObjectURL(png);
  const link = document.createElement("a");
  link.href = url;
  link.download = work + "-edit.png";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** The full miniPaint editor over the studio window, with a way back. */
export default function MiniPaintEditor() {
  const work = useEditor((s) => s.work);
  return work ? <EditorSession key={work} work={work} /> : null;
}

function EditorSession({ work }: { work: string }) {
  const recovered = useEditor(s => s.recovered);
  const [projectVersion] = useState(currentProjectVersion);
  const modal = useRef<HTMLDivElement>(null);
  useModalTab(modal);
  const [modified, setModified] = useState(false);
  const [inserted, setInserted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const baseline = useRef<unknown>(null);
  const close = useEditor((s) => s.close);
  const { t, i18n } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const attempt = useRef(0);
  const [settled, setSettled] = useState<{ work: string; check: number; phase: Phase } | null>(null);
  const [check, setCheck] = useState(0);
  const generation = useRef(0);
  const [loaded, setLoaded] = useState(0);
  const resetFrame = (ok: boolean) => {
    generation.current += 1;
    setLoaded(ok ? generation.current : 0);
    baseline.current = null;
    setInserted(false);
    setModified(false);
    setFailure(null);
    setSaveError(null);
  };
  const [failure, setFailure] = useState<{ work: string; detail: string } | null>(null);
  // An iframe navigation destroys the document, so keep its language fixed during an edit.
  const [lang] = useState(() => (i18n.resolvedLanguage ?? i18n.language ?? "en").slice(0, 2).toLowerCase());
  const [layerName] = useState(() => t("editor.layerName"));
  const [notReady] = useState(() => t("editor.notReady"));
  const phase: Phase = settled && settled.work === work && settled.check === check ? settled.phase : { kind: "checking" };
  const ready = phase.kind === "ready";
  const folder = ready && phase.version ? "@" + encodeURIComponent(phase.version) + "/" : "";
  const src = `/editor/files/${folder}index.html?lang=${LANGUAGES.has(lang) ? lang : "en"}`;
  const busy = phase.kind === "installing";
  const problem = failure?.work === work ? failure.detail : null;

  useEffect(() => {
    if (!inserted) return;
    const remember = (event: PageTransitionEvent) => {
      if (!event.persisted) rememberEditorSource(work, projectVersion);
    };
    window.addEventListener("pagehide", remember);
    return () => {
      window.removeEventListener("pagehide", remember);
      forgetEditorSource();
    };
  }, [inserted, projectVersion, work]);

  const requestClose = useCallback(() => {
    if (saving) return;
    if (inserted && lastEdit(frame.current?.contentWindow ?? null) !== baseline.current) setModified(true);
    else close();
  }, [close, inserted, saving]);
  useEscapeLayer(requestClose, !modified, true, modal);

  const saveCopy = async () => {
    const win = frame.current?.contentWindow;
    if (!win || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await downloadCopy(win, work);
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const id = ++attempt.current;
    if (!work) return;
    const put = (next: Phase) => { if (attempt.current === id) setSettled({ work, check, phase: next }); };
    void (async () => {
      if (pendingInstall) {
        try {
          put({ kind: "ready", version: await pendingInstall });
        } catch (error) {
          put({ kind: "error", detail: errorText(error), again: "install" });
        }
        return;
      }
      try {
        const status = await getCoded<EditorStatus>("/editor/status");
        if (typeof status?.installed !== "boolean") throw new Error("editor_status_invalid");
        if (recovered && !status.installed) {
          if (attempt.current === id && useEditor.getState().work === work) close();
          return;
        }
        if (!recovered && status.installed && status.update && status.version) {
          put({ kind: "offer", version: status.version, update: status.update });
        } else put(status.installed ? { kind: "ready", version: status.version } : { kind: "missing" });
      } catch (error) {
        put({ kind: "error", detail: errorText(error), again: "status" });
      }
    })();
  }, [work, check, recovered, close]);

  const install = async () => {
    if (!work) return;
    const id = ++attempt.current;
    const put = (next: Phase) => { if (attempt.current === id) setSettled({ work, check, phase: next }); };
    put({ kind: "installing" });
    try {
      put({ kind: "ready", version: await installEditor() });
    } catch (error) {
      put({ kind: "error", detail: errorText(error), again: "install" });
    }
  };

  useEffect(() => {
    const opener = document.activeElement;
    back.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected &&
        !opener.closest("[hidden],[inert],[aria-hidden=true]") && !opener.matches(":disabled")) {
        opener.focus();
        if (document.activeElement === opener) return;
      }
      Array.from(document.querySelectorAll<HTMLButtonElement>("button[data-work-id]"))
        .find(tile => tile.dataset.workId === work && !tile.closest("[hidden],[inert],[aria-hidden=true]"))?.focus();
    };
  }, [work]);

  const card = phase.kind === "missing" || phase.kind === "offer" || phase.kind === "error" ? phase.kind : null;
  useEffect(() => {
    if (card) main.current?.focus();
  }, [card]);

  useEffect(() => {
    if (!work || !ready || !loaded) return;
    let cancelled = false;
    const win = frame.current?.contentWindow as MiniPaintWindow | null;
    if (!win) return;
    const doc = win.document;
    const current = () => !cancelled && generation.current === loaded && frame.current?.contentDocument === doc;
    const onTheme = () => { if (current()) paintTheme(win); };
    const scheme = window.matchMedia?.("(prefers-color-scheme: light)");
    const prepare = async () => {
      try {
        for (let i = 0; i < 100 && current() && !win.Layers; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
        if (!current()) return;
        if (!win.Layers) {
          setFailure({ work, detail: notReady });
          return;
        }
        paintTheme(win);
        window.addEventListener(THEME_EVENT, onTheme);
        scheme?.addEventListener?.("change", onTheme);
        await insertPicture(win, work, layerName, current);
        if (!current()) return;
        baseline.current = lastEdit(win);
        setInserted(true);
      } catch (error) {
        if (current()) setFailure({ work, detail: errorText(error) });
      }
    };
    void prepare();
    return () => {
      cancelled = true;
      window.removeEventListener(THEME_EVENT, onTheme);
      scheme?.removeEventListener?.("change", onTheme);
    };
  }, [work, ready, loaded, layerName, notReady]);

  return (
    <div ref={modal} className="ed-overlay" onKeyDown={event => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.nativeEvent.isComposing ||
        (event.code !== "KeyS" && event.key.toLowerCase() !== "s") || event.defaultPrevented) return;
      if (modified || topModal(document) !== modal.current) return;
      event.preventDefault();
      event.stopPropagation();
      if (inserted && !event.repeat) void saveCopy();
    }} role="dialog" aria-modal="true" aria-label={t("editor.title")}>
      <header className="ed-head">
        <button type="button" ref={back} className="cr-chip ed-back" disabled={saving} onClick={requestClose}>
          <ArrowLeft size={15} aria-hidden />{t("editor.back")}
        </button>
        <span className="ed-title">{t("editor.title")}</span>
        {inserted && <button type="button" className="ed-main ed-save" disabled={saving} onClick={() => void saveCopy()}>
          {saving && <Loader2 size={14} className="ed-spin" aria-hidden />}{t("editor.exportCopy")}
        </button>}
      </header>
      {modified && <ConfirmDialog danger title={t("editor.back")} message={t("editor.unsaved")}
        confirmLabel={t("editor.discard")} onConfirm={close} onCancel={() => setModified(false)} />}
      {recovered && inserted && <div className="cr-note" role="status">{t("editor.sourceRestored")}</div>}
      {saveError && <div className="ed-problem" role="alert">{t("editor.exportError", { detail: saveError })}</div>}
      {problem && <div className="ed-problem" role="alert">
        {t("editor.problem", { detail: problem })}
        <button type="button" className="ed-main" onClick={() => {
          setFailure(null);
          resetFrame(false);
          void install();
        }}>{t("editor.tryAgain")}</button>
      </div>}
      {ready ? (
        <iframe key={work} tabIndex={0} ref={frame} hidden={!!problem} inert={!inserted} className="ed-frame" title={t("editor.title")} src={src} onErrorCapture={() => { resetFrame(false); setFailure({ work, detail: notReady }); }}
          onLoad={() => resetFrame(true)} />
      ) : (
        <div className="ed-body">
          {phase.kind === "checking" ? (
            <Loader2 size={22} className="ed-spin" aria-hidden />
          ) : (
            <div className="ed-card anim-pop">
              {phase.kind === "error" ? (
                <p className="ed-error" role="alert">{t("editor.installError", { detail: phase.detail })}</p>
              ) : phase.kind === "offer" ? (
                <p>{t("editor.updateAvailable", { version: phase.update })}</p>
              ) : busy ? (
                <p className="ed-row" role="status"><Loader2 size={16} className="ed-spin" aria-hidden />{t("editor.installing")}</p>
              ) : (
                <p>{t("editor.notInstalled")}</p>
              )}
              <div className="ed-acts">
                <button
                  type="button"
                  ref={main}
                  className="ed-main"
                  disabled={busy}
                  onClick={() => (phase.kind === "error" && phase.again === "status" ? setCheck((n) => n + 1) : void install())}
                >
                  {phase.kind === "error" ? t("editor.tryAgain") : phase.kind === "offer" ? t("editor.update") : t("editor.install")}
                </button>
                {phase.kind === "offer" && <button type="button" className="cr-chip ed-back"
                  onClick={() => setSettled({ work, check, phase: { kind: "ready", version: phase.version } })}>
                  {t("editor.keepVersion", { version: phase.version })}
                </button>}
                <button type="button" className="cr-chip ed-back" disabled={saving} onClick={requestClose}>{t("editor.back")}</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
