// i18n — 6 languages, auto-detected from the browser/OS locale (navigator.language), EN fallback, manual switch.
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
import zh from "../locales/zh.json";
import es from "../locales/es.json";
import pt from "../locales/pt.json";
import fr from "../locales/fr.json";

export const LANGS = ["en", "ru", "zh", "es", "pt", "fr"] as const;
export type Lang = (typeof LANGS)[number];

export const LANG_NAMES: Record<Lang, string> = { en: "English", ru: "Русский", zh: "中文", es: "Español", pt: "Português", fr: "Français" };

const isLang = (v: string): v is Lang => (LANGS as readonly string[]).includes(v);
const detect = (): Lang => {
  try {                                                     // ?lang=xx is a deep link to a language
    const q = new URLSearchParams(location.search).get("lang");
    if (q && isLang(q)) return q;
  } catch { /* no URL or DOM */ }
  const stored = localStorage.getItem("lang");
  if (stored && isLang(stored)) return stored;
  const nav = (navigator.language || "en").slice(0, 2).toLowerCase();
  return isLang(nav) ? nav : "en";
};

// The namespace wrapper { t: ... } is applied once to all bundles.
const BUNDLES = { en, ru, zh, es, pt, fr };
const resources = Object.fromEntries(Object.entries(BUNDLES).map(([k, v]) => [k, { t: v }]));

i18n.use(initReactI18next).init({
  resources,
  lng: detect(),
  fallbackLng: "en",
  defaultNS: "t",
  interpolation: { escapeValue: false },
});

// Keep <html lang> in sync with the ACTIVE language. The static index.html ships lang="en", which made
// Chrome treat the page as English (offering to "translate from English") even when the UI is Russian.
const _applyHtmlLang = (l: string) => { try { document.documentElement.lang = l; } catch { /* SSR/no-DOM */ } };
_applyHtmlLang(i18n.language);
i18n.on("languageChanged", _applyHtmlLang);

// The server speaks the window's language: it is told at start and on every change.
const _tellServer = (l: string, byItself = false) => { void fetch("/settings/ui-lang", { method: "PUT", headers: { "Content-Type": "application/json", ...(byItself ? { "x-hub-skip": "1" } : {}) }, body: JSON.stringify({ lang: l.split("-")[0] }) }).catch((error: unknown) => console.error("[ERROR] telling the server the interface language:", error)); };
i18n.on("languageChanged", (l: string) => _tellServer(l));

/** Tells the service the window's language at start; the window's entry point calls it, a module that only imports i18n does not. */
export const tellServerLanguage = (): void => _tellServer(i18n.language, true);

export const setLang = (l: Lang) => { localStorage.setItem("lang", l); i18n.changeLanguage(l); };
export default i18n;
