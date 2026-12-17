import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { expect, it, onTestFinished } from "vitest";
import AssetPage from "../src/components/models/AssetPage";
import { useCreate } from "../src/components/create/createStore";
import type { Asset } from "../src/lib/catalog";
import fr from "../src/locales/fr.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("shows only recorded frequencies and inserts the original trigger word", async () => {
  const asset: Asset = {
    id: "installed", name: "Installed LoRA", kind: "lora", sub_kind: null, family: null, base: null,
    file: "models/lora/installed.safetensors", bytes: 100, sha256: "abc", verified: true, origin: null,
    triggers: [
      { word: "Unmatched", from: "sidecar" },
      { word: "matched", from: "site" },
      { word: "\u00c9lan", from: "site" },
      { word: "Elan", from: "sidecar" },
      { word: "\u03bf\u03c2", from: "site" },
      { word: "zero", from: "header" },
      { word: "malformed", from: "header" },
    ],
    licence: null, description: null, installed_at: null, cover: false, examples: [], copies: [], problems: [],
  };
  const i18n = createInstance();
  await i18n.init({ lng: "fr", resources: { fr: { translation: fr } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const originalPrompt = useCreate.getState().prompt;
  onTestFinished(() => {
    act(() => root.unmount());
    host.remove();
    useCreate.getState().set({ prompt: originalPrompt });
  });
  useCreate.getState().set({ prompt: "" });
  const tags = [
    { word: "unmatched", count: 12 },
    { word: " MATCHED ", count: 3 },
    { word: "\u03bf\u03c3", count: 5 },
    { word: "matched", count: 12345 },
    { word: "\u0085\u00e9LAN\u2003", count: 12 },
    { word: "zero", count: 0 },
    { word: "malformed", count: 1.5 },
  ];
  const render = (card: Asset) => act(() => root.render(createElement(I18nextProvider, { i18n },
    createElement(AssetPage, { asset: card, families: [] }))));
  await render({ ...asset, header: { tags } });

  const buttons = [...host.querySelectorAll<HTMLButtonElement>(".md-words button")];
  const words = asset.triggers.map(({ word }) => word);
  expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(words);
  expect(buttons.map((button) => button.firstChild?.textContent)).toEqual(words);
  expect(buttons.map((button) => button.querySelector("small")?.textContent)).toEqual([
    " (12)", ` (${new Intl.NumberFormat("fr").format(12345)})`, " (12)", undefined, " (5)", undefined, undefined,
  ]);
  act(() => buttons[1].click());
  expect(useCreate.getState().prompt).toBe("matched");
  act(() => buttons[2].click());
  expect(useCreate.getState().prompt).toBe("matched, \u00c9lan");

  await render({ ...asset, id: "without-header" });
  expect([...host.querySelectorAll(".md-words button")].map((button) => button.textContent)).toEqual(words);
});
