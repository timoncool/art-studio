import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SelectionPlatforms } from "../src/components/models/FamilyBlock";
import type { SelectionRow } from "../src/lib/families";
import ru from "../src/locales/ru.json";

const source = "https://example.org/selection-test-fixture";
const longBuildId = "test-build-with-a-long-unbroken-identifier-for-a-narrow-family-card";
const row: SelectionRow = {
  quant: "Q4_K_M", bytes: 1, need: null, configuration: "selected", parts: [],
  licence: { name: null, url: null }, access: "open", original_access: null, default_steps: 8,
  edit_claims: ["edit_by_references"], control_claims: [], lora_enabled_here: true, lora_weight: 1.5,
  platforms: [
    { platform: "windows-x86_64", release: "test-v1", build: longBuildId, status: "unverified" },
    { platform: "windows-x86_64", release: "test-v2", build: longBuildId, status: "published_match" },
  ],
  recorded: [
    {
      platform: "windows-x86_64", release: "test-v1", build: longBuildId,
      components: ["Qwen3-VL 4B Q4_K_M", "Wan 2.1 VAE"], modes: ["create"],
      source, hardware: "Test fixture", width: 768, height: 768, identity: null, step_range: null,
    },
  ],
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("family selection evidence", () => {
  const host = document.createElement("div");
  let root: ReturnType<typeof createRoot>;

  beforeEach(async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "ru", resources: { ru: { translation: ru } } });
    host.style.width = "240px";
    document.body.append(host);
    root = createRoot(host);
    act(() => root.render(createElement(I18nextProvider, {
      i18n,
      children: createElement("ul", null, createElement(SelectionPlatforms, { row })),
    })));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("exposes a native evidence link with a visible keyboard focus style", () => {
    const link = host.querySelector("a")!;
    expect(link.getAttribute("href")).toBe(source);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.textContent).toBe(ru.runs.activity.source);
    expect(link.tabIndex).toBe(0);
    expect(link.classList.contains("focus-visible:outline-2")).toBe(true);
    link.focus();
    expect(document.activeElement).toBe(link);
  });

  it("keeps long identifiers wrappable and separates published matches, unverified builds and unknown steps in Russian", () => {
    const cell = host.querySelector("ul > li")!;
    expect(cell.classList.contains("min-w-0")).toBe(true);
    expect(cell.classList.contains("max-w-full")).toBe(true);
    expect(cell.classList.contains("[overflow-wrap:anywhere]")).toBe(true);
    const [unverified, published, measured] = Array.from(cell.querySelectorAll("ul > li"));
    expect(unverified.textContent).toContain(ru.models.families.selection.unverified);
    expect(published.textContent).toContain(ru.models.families.selection.publishedMatch);
    expect(published.textContent).not.toContain(ru.models.families.selection.localUnverified);
    for (const value of [longBuildId, "Qwen3-VL 4B Q4_K_M", "Wan 2.1 VAE", ru.runs.source.none]) {
      expect(measured.textContent).toContain(value);
    }
    expect(measured.textContent).not.toContain(ru.models.families.selection.publishedMatch);
    expect(cell.textContent).toContain(ru.models.families.selection.recorded);
  });
});
