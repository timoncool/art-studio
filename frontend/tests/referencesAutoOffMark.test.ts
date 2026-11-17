import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, describe, expect, it } from "vitest";
import en from "../src/locales/en.json";
import ru from "../src/locales/ru.json";
import zh from "../src/locales/zh.json";
import es from "../src/locales/es.json";
import pt from "../src/locales/pt.json";
import fr from "../src/locales/fr.json";
import Body from "../src/components/create/sections/references/Body";
import { useReferences } from "../src/components/create/sections/references/store";
import type { Slot } from "../src/components/create/sections/references/logic";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BUNDLES = { en, ru, zh, es, pt, fr };
const slot = (id: string, change: Partial<Slot> = {}): Slot => ({
  id, source: { work: `w-${id}` }, width: 1000, height: 1000, enabled: true, meaning: "none", crop: null, pad: null, offer: false,
  sent: { state: "ready", ref: { work: `w-${id}` } }, ...change,
});

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  useReferences.setState({ slots: [] });
});

async function show(lang: keyof typeof BUNDLES): Promise<HTMLDivElement> {
  const i18n = createInstance();
  await i18n.init({ resources: Object.fromEntries(Object.entries(BUNDLES).map(([k, v]) => [k, { t: v }])), lng: lang, fallbackLng: false, defaultNS: "t", interpolation: { escapeValue: false } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(Body, { model: undefined }))));
  return host;
}

describe("a reference switched off by a model switch", () => {
  it("carries a mark in every language; a manual off and an active slot carry none", async () => {
    for (const lang of Object.keys(BUNDLES) as (keyof typeof BUNDLES)[]) {
      useReferences.setState({ slots: [slot("a", { enabled: false, autoOff: true }), slot("b", { enabled: false }), slot("c")] });
      const el = await show(lang);
      const marks = [...el.querySelectorAll("li")].map((li) => li.textContent?.includes((BUNDLES[lang].create.refs as { autoOff: string }).autoOff) ?? false);
      expect(marks, lang).toEqual([true, false, false]);
      act(() => root?.unmount());
      host?.remove();
    }
  });

  it("the six texts differ from English", () => {
    const english = en.create.refs.autoOff;
    for (const lang of ["ru", "zh", "es", "pt", "fr"] as const) expect((BUNDLES[lang].create.refs as { autoOff: string }).autoOff).not.toBe(english);
  });
});
