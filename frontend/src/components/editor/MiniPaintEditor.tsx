import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft } from "lucide-react";
import { art } from "../../lib/art";
import { THEME_EVENT } from "../../lib/theme";
import { useEditor } from "./editorStore";
import "./editor.css";

const LANGUAGES = new Set(["ar", "de", "el", "en", "es", "fr", "it", "ja", "ko", "lt", "nl", "pt", "ru", "tr", "uk", "zh"]);

type MiniPaintWindow = Window & {
  Layers?: {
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
    --button-text-color-active: #ffffff;
    --button-shadow-color: ${dark ? "rgba(0, 0, 0, 0.35)" : "rgba(15, 23, 42, 0.12)"};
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
    --text-color-active: #ffffff;
    --border-color: ${border};
    --scrollbar-track-color: ${surface};
    --scrollbar-thumb-color: ${border};
    --button-border-radius: 8px;
    --input-border-radius: 8px;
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

async function insertPicture(win: MiniPaintWindow, work: string, name: string): Promise<void> {
  const response = await fetch(art.fileUrl(work));
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const blob = await response.blob();
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(blob);
  });
  const img = win.document.createElement("img");
  img.src = dataUrl;
  await (img.decode ? img.decode() : new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("image failed"));
  }));
  await win.Layers!.insert({
    name, type: "image", data: img,
    width: img.naturalWidth, height: img.naturalHeight,
    width_original: img.naturalWidth, height_original: img.naturalHeight,
  });
}

/** The full miniPaint editor over the studio window, with a way back. */
export default function MiniPaintEditor() {
  const work = useEditor((s) => s.work);
  const close = useEditor((s) => s.close);
  const { t, i18n } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const [readyWork, setReadyWork] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ work: string; detail: string } | null>(null);
  const lang = (i18n.resolvedLanguage ?? i18n.language ?? "en").slice(0, 2).toLowerCase();
  const src = `/minipaint/index.html?lang=${LANGUAGES.has(lang) ? lang : "en"}`;
  const loaded = !!work && readyWork === work;
  const problem = failure?.work === work ? failure.detail : null;

  useEffect(() => {
    if (!work || !loaded) return;
    let cancelled = false;
    const win = frame.current?.contentWindow as MiniPaintWindow | null;
    if (!win) return;
    const prepare = async () => {
      for (let i = 0; i < 100 && !win.Layers; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
      if (cancelled || !win.Layers) {
        if (!cancelled) setFailure({ work, detail: t("editor.notReady") });
        return;
      }
      paintTheme(win);
      try {
        await insertPicture(win, work, t("editor.layerName"));
      } catch (error) {
        if (!cancelled) setFailure({ work, detail: error instanceof Error ? error.message : String(error) });
      }
    };
    void prepare();
    const onTheme = () => paintTheme(win);
    window.addEventListener(THEME_EVENT, onTheme);
    return () => { cancelled = true; window.removeEventListener(THEME_EVENT, onTheme); };
  }, [work, loaded, t]);

  if (!work) return null;
  return (
    <div className="ed-overlay" role="dialog" aria-modal="true" aria-label={t("editor.title")}>
      <header className="ed-head">
        <button type="button" className="cr-chip ed-back" onClick={close}>
          <ArrowLeft size={15} aria-hidden />{t("editor.back")}
        </button>
        <span className="ed-title">{t("editor.title")}</span>
        {problem && <span className="ed-problem" role="alert">{t("editor.problem", { detail: problem })}</span>}
      </header>
      <iframe key={work} ref={frame} className="ed-frame" title={t("editor.title")} src={src} onLoad={() => setReadyWork(work)} />
    </div>
  );
}
