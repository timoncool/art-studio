import { createInstance } from "i18next";
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { expect, it, vi } from "vitest";
import { SearchChips } from "../src/components/create/search/SearchChips";
import { createWorksSearch } from "../src/components/create/search/searchStore";
import { art } from "../src/lib/art";
import en from "../src/locales/en.json";

it("keeps focus on a surviving chip when removing the last of several", async () => {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { translation: en } }, lng: "en" });
  const store = createWorksSearch({ alwaysOpen: true });
  const read = vi.spyOn(art, "works").mockResolvedValue({ works: [], next: null });
  const words = "blue fox";
  store.getState().applyState({ ...store.getState().state, words, models: ["Alpha", "Beta", "Gamma"] });

  function FocusOwner() {
    const input = useRef<HTMLInputElement>(null);
    const searchWords = store((current) => current.state.words);
    return (
      <>
        <input ref={input} type="search" value={searchWords} onChange={(event) => store.getState().setWords(event.target.value)} />
        <SearchChips store={store} modelName={(id) => id} onCleared={() => input.current?.focus()} />
      </>
    );
  }

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<I18nextProvider i18n={i18n}><FocusOwner /></I18nextProvider>));
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    const chip = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t("create.search.removeChip", { name })}"]`)!;
    const activate = (button: HTMLButtonElement) => act(async () => {
      button.focus();
      button.click();
    });

    await activate(chip("Beta"));
    expect(document.activeElement).toBe(chip("Gamma"));
    await activate(chip("Gamma"));
    expect(document.activeElement).toBe(chip("Alpha"));
    await activate(chip("Alpha"));
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe(words);
    expect(store.getState().state.models).toEqual([]);

    await act(async () => store.getState().setFilters({ models: ["Alpha", "Beta"] }));
    const reset = [...host.querySelectorAll("button")].find((button) => button.textContent === en.create.search.reset)!;
    await activate(reset);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe(words);
    expect(store.getState().state.models).toEqual([]);
  } finally {
    act(() => root.unmount());
    host.remove();
    read.mockRestore();
    vi.unstubAllGlobals();
  }
});
