import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { expect, it, vi } from "vitest";
import InterfaceSection from "../src/components/settings/InterfaceSection";
import i18n from "../src/lib/i18n";
import { savedTheme } from "../src/lib/theme";
import { storedUiScale } from "../src/lib/uiScale";
import fr from "../src/locales/fr.json";
import pt from "../src/locales/pt.json";
import { putSwatchTokens } from "./themeTokens";

it("Interface settings keep labels and localized scale associated", async () => {
  const previousLanguage = i18n.language;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  putSwatchTokens();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);

  try {
    await i18n.changeLanguage("fr");
    // Changing language persists /settings/ui-lang. Only observe requests caused by mounting the pane.
    vi.mocked(fetch).mockClear();
    await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(InterfaceSection))));
    expect(host.textContent).not.toContain(i18n.t("detector.title"));
    expect(host.textContent).not.toContain(i18n.t("media.storage"));
    expect(host.textContent).not.toContain(i18n.t("prefs.preview.title"));
    expect(fetch).not.toHaveBeenCalled();
    const [language, theme] = host.querySelectorAll("select");
    const scale = host.querySelector<HTMLInputElement>('input[type="range"]')!;
    const changeSelect = (control: HTMLSelectElement, value: string) => act(async () => {
      control.value = value;
      control.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await changeSelect(theme, "light");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(scale, "130");
      scale.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(savedTheme()).toBe("light");
    expect(storedUiScale()).toBe(130);

    for (const [locale, bundle] of [["fr", fr], ["pt", pt], ["fr", fr]] as const) {
      await changeSelect(language, locale);
      expect(i18n.language).toBe(locale);
      expect(theme.selectedOptions[0].textContent).toBe(bundle.prefs.theme_light);
      expect(scale.value).toBe("130");

      const percent = new Intl.NumberFormat(locale, { style: "percent" }).format(1.3);
      expect(scale.getAttribute("aria-valuetext")).toBe(percent);
      expect(scale.nextElementSibling?.textContent).toBe(percent);
      expect(scale.parentElement?.classList.contains("flex-wrap")).toBe(true);

      for (const [control, labelText] of [
        [language, bundle.prefs.uiLanguage], [theme, bundle.prefs.theme], [scale, bundle.prefs.uiScale],
      ] as const) {
        const label = control.labels?.[0];
        expect(label?.control).toBe(control);
        expect(label?.textContent).toBe(labelText);
        expect(label?.closest(".flex-wrap")?.contains(control)).toBe(true);
        expect(control.tabIndex).toBe(0);
        control.focus();
        expect(document.activeElement).toBe(control);
        expect(control.dispatchEvent(new KeyboardEvent("keydown", {
          key: control === scale ? "ArrowRight" : "ArrowDown", bubbles: true, cancelable: true,
        }))).toBe(true);
      }
    }
  } finally {
    act(() => root.unmount());
    host.remove();
    await i18n.changeLanguage(previousLanguage);
    localStorage.clear();
    document.documentElement.removeAttribute("style");
    delete document.documentElement.dataset.theme;
    vi.unstubAllGlobals();
  }
});
