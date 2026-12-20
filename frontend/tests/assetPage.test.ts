import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { expect, it, onTestFinished } from "vitest";
import AssetPage from "../src/components/models/AssetPage";
import { useCreate } from "../src/components/create/createStore";
import type { Asset } from "../src/lib/catalog";
import type { ModelCard } from "../src/lib/art";
import { useStore } from "../src/store";
import fr from "../src/locales/fr.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("selects the installed checkpoint by digest, never just a similar base or an example", async () => {
  const sha256 = "a".repeat(64);
  const asset: Asset = {
    id: sha256.slice(0, 32), name: "Ink", kind: "checkpoint", sub_kind: null, family: "krea2-turbo", base: null,
    file: "models/checkpoint/krea2-turbo/ink.gguf", bytes: 90, sha256, verified: true, origin: null,
    licence: null, description: null, installed_at: null, cover: false, examples: [], copies: [], problems: [], triggers: [],
  };
  const i18n = createInstance();
  await i18n.init({ lng: "fr", resources: { fr: { translation: fr } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const original = useCreate.getState();
  const section = useStore.getState().section;
  let selected: string | null | undefined;
  onTestFinished(() => {
    act(() => root.unmount());
    host.remove();
    useStore.setState({ section });
    useCreate.setState(original);
  });
  const base = { id: asset.family, family: asset.family, place: "local" } as ModelCard;
  const card = { ...base, id: "checkpoint-" + sha256 };
  useCreate.setState({ models: [base], modelId: base.id, set: patch => { selected = patch.modelId; } });
  await act(() => root.render(createElement(I18nextProvider, { i18n },
    createElement(AssetPage, { asset, families: [] }))));
  expect(host.textContent).toContain(fr.models.checkpointOffline);
  const action = () => host.querySelector<HTMLButtonElement>(".md-left .md-btn");
  expect(action()).toBeNull();
  await act(() => { useCreate.setState({ models: [{ ...base, engine: "sdcpp" }, card] }); });
  const selector = host.querySelector("select[aria-describedby=checkpoint-warning]");
  expect(selector).not.toBeNull();
  expect(host.querySelector("#checkpoint-warning")?.textContent).toContain(fr.models.checkpointWarning);
  await act(() => action()!.click());
  expect(selected).toBe(card.id);
  expect(useStore.getState().section).toBe("create");
});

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
      { word: "zero", from: "site" },
      { word: "malformed", from: "sidecar" },
      { word: "dataset-only", from: "header" },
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
    { word: "dataset-only", count: 123 },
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
  const words = ["Unmatched", "matched", "Élan", "Elan", "ος", "zero", "malformed"];
  expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(words);
  expect(buttons.map((button) => button.firstChild?.textContent)).toEqual(words);
  expect(buttons.map((button) => button.querySelector("small")?.textContent)).toEqual([
    " (12)", ` (${new Intl.NumberFormat("fr").format(12345)})`, " (12)", undefined, " (5)", undefined, undefined,
  ]);
  act(() => buttons[1].click());
  expect(useCreate.getState().prompt).toBe("matched");
  act(() => buttons[2].click());
  expect(useCreate.getState().prompt).toBe("matched, \u00c9lan");

  useCreate.getState().set({ prompt: "" });
  const all = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    button => button.textContent === i18n.t("models.page.allToPrompt"),
  );
  act(() => all!.click());
  expect(useCreate.getState().prompt).toBe(words.join(", "));

  await render({ ...asset, id: "without-header" });
  expect([...host.querySelectorAll(".md-words button")].map((button) => button.textContent)).toEqual(words);
});
