import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";
import ru from "../src/locales/ru.json";
import zh from "../src/locales/zh.json";
import es from "../src/locales/es.json";
import pt from "../src/locales/pt.json";
import fr from "../src/locales/fr.json";

vi.mock("../src/lib/api", () => ({ api: { setupStatus: () => Promise.resolve({ gpu: null }) } }));
vi.stubGlobal("__APP_VERSION__", "1.2.3");

const { default: AboutBlocks } = await import("../src/components/shell/AboutBlocks");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BUNDLES = { en, ru, zh, es, pt, fr };
const WALLETS = ["1E7dHL22RpyhJGVpcvKdbyZgksSYkYeEBC", "0xb5db65adf478983186d4897ba92fe2c25c594a0c", "TQST9Lp2TjK6FiVkn4fwfGUee7NmkxEE7C"];

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

async function show(lang: keyof typeof BUNDLES, withSettings = false): Promise<HTMLDivElement> {
  const i18n = createInstance();
  await i18n.init({ resources: Object.fromEntries(Object.entries(BUNDLES).map(([k, v]) => [k, { t: v }])), lng: lang, fallbackLng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(AboutBlocks),
    withSettings && createElement<{ prefix?: string }>(AboutBlocks, { prefix: "settings-" }))));
  return host;
}

describe("About blocks", () => {
  it("shows the studio, the author and the support, in this order", async () => {
    const el = await show("en");
    const sections = [...el.querySelectorAll("section")];
    expect(sections.map((s) => s.getAttribute("aria-labelledby"))).toEqual(["about-studio", "about-author", "about-support"]);
    expect(sections.map((s) => s.querySelector("h4")?.id)).toEqual(["about-studio", "about-author", "about-support"]);
    expect(sections[0].textContent).toContain("Art Studio");
    expect(sections[0].textContent).toContain("v1.2.3");
    expect(sections[1].textContent).toContain("Nerual Dreming");
  });

  it("labels author and donation sections locally when Help overlays Settings", async () => {
    const el = await show("ru", true);
    const sections = [...el.querySelectorAll("section")];
    expect(sections).toHaveLength(6);
    for (const section of sections) {
      const id = section.getAttribute("aria-labelledby")!;
      expect(document.getElementById(id)).toBe(section.querySelector("h4"));
      expect(el.querySelectorAll("#" + id)).toHaveLength(1);
    }
  });

  const drafts = (Object.keys(BUNDLES) as (keyof typeof BUNDLES)[]).flatMap(lang =>
    (["bug", "idea", "question"] as const).map((kind, index) => ({ lang, kind, number: index + 1 })));
  it.each(drafts)("$lang $kind: keeps this window's language from preview through submission", async ({ lang, kind, number }) => {
    const el = await show(lang);
    const ui = BUNDLES[lang].issueForm;
    const calls: { path: string; data: unknown }[] = [];
    const mock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const data = JSON.parse(String(init?.body));
      calls.push({ path: String(input), data });
      return Response.json(String(input).endsWith("preview") ? data : { number: 31 });
    });
    vi.useFakeTimers();
    try {
      await act(async () => el.querySelector<HTMLButtonElement>("button[aria-haspopup=dialog]")!.click());
      const form = document.querySelector<HTMLElement>("[data-problem-report]")!;
      const click = async (label: string) => act(async () => {
        [...form.querySelectorAll("button")].find(b => b.textContent === label)!.click();
      });
      await click(ui[kind]);
      const fields = [...form.querySelectorAll("textarea")];
      expect(fields).toHaveLength(kind === "question" ? 1 : 3);
      for (const field of fields) {
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Example: " + field.name);
          field.dispatchEvent(new Event("input", { bubbles: true }));
        });
      }
      const url = new URL(form.querySelector<HTMLAnchorElement>("a")!.href);
      expect(url.pathname).toBe("/timoncool/art-studio/issues/new");
      expect(url.searchParams.get("template")).toBe([Object.keys(BUNDLES).indexOf(lang) + 1, lang, number, kind].join("-") + ".yml");
      await click(ui.preview);
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ path: "/v1/problem/preview", data: { kind, ui_lang: lang } });
      await click(ui.send);
      expect(calls).toHaveLength(2);
      expect(calls[1]).toEqual({ path: "/v1/problem/report", data: calls[0].data });
      expect(form.textContent).toContain("#31");
    } finally {
      vi.useRealTimers();
      mock.mockRestore();
    }
  });

  it("the studio block offers the problem report and GitHub", async () => {
    const el = await show("en");
    const links = [...el.querySelectorAll("section")[0].querySelectorAll("a")];
    const report = el.querySelector<HTMLButtonElement>("button[aria-haspopup=dialog]")!;
    expect(report.textContent).toBe("Report a problem");
    expect(links.map(a => a.href)).toEqual(["https://github.com/timoncool/art-studio"]);
    await act(async () => report.click());
    expect(document.querySelector("[data-problem-report] textarea")).not.toBeNull();
    expect(document.querySelector("[data-problem-report] a")?.getAttribute("href")).toContain("template=1-en-1-bug.yml");
  });

  it("the author's links are the UMS set, wrapping on narrow screens, signed \"Network · name\"", async () => {
    const el = await show("en");
    const links = [...el.querySelectorAll("section")[1].querySelectorAll("a")];
    expect(links.map((a) => a.querySelector("span")?.textContent)).toEqual(["Telegram · @nerual_dreming", "Telegram · @neuroport", "X · @nerualdreming", "GitHub · timoncool"]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://t.me/nerual_dreming", "https://t.me/neuroport", "https://x.com/nerualdreming", "https://github.com/timoncool"]);
    expect(el.querySelector("section:nth-of-type(2) .flex-wrap")).not.toBeNull();
    expect(el.innerHTML).not.toMatch(/neuro-cartel|artgeneration|MiniMax|ACE-Step/i);
  });

  it("support has keyboard-focusable links that open safely: lava.top, Boosty and support page", async () => {
    const el = await show("en");
    const links = [...el.querySelectorAll("section")[2].querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "https://app.lava.top/products/b2b5622d-76aa-4f3f-a551-863974877dc5/46fa7e6f-7a34-4c7c-b171-fab47d03eae0?currency=USD",
      "https://boosty.to/neuro_art",
      "https://timoncool.github.io/art-studio/donate.html?from=app&lang=en",
    ]);
    expect(links[0].textContent).toContain("RUB · USD · EUR");
    expect(links[0].textContent).toContain(en.help.supportAnyCountryMethods);
    expect(links[1].textContent).toContain(en.help.supportCisMethods);
    expect(links[2].textContent).toEqual(en.help.supportPageButton);
    for (const link of links) {
      expect(link.tabIndex).toBe(0);
      link.focus();
      expect(document.activeElement).toBe(link);
      expect(link.target).toBe("_blank");
      expect(link.relList.contains("noreferrer")).toBe(true);
    }
  });

  for (const lang of Object.keys(BUNDLES) as (keyof typeof BUNDLES)[]) {
    it(`${lang}: payment methods without wallet addresses, no emoji, no raw keys`, async () => {
      const el = await show(lang);
      for (const address of WALLETS) expect(el.innerHTML).not.toContain(address);
      const support = el.querySelectorAll("section")[2];
      expect(support.textContent).toContain("PayPal");
      expect(support.querySelectorAll("a")).toHaveLength(3);
      expect(support.lastElementChild?.textContent).toBe(BUNDLES[lang].help.supportThanks);
      expect(support.querySelectorAll("a")[2].href).toContain("lang=" + lang);
      expect(el.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(el.textContent).not.toMatch(/\b(help|app|prefs)\.[a-zA-Z]+/);
      expect(el.querySelectorAll("code, [aria-expanded], button:not([aria-haspopup=dialog])").length).toBe(0);
      expect(el.querySelectorAll("section").length).toBe(3);
      expect(support.textContent).toContain(BUNDLES[lang].help.supportCisMethods);
    });
  }
});
