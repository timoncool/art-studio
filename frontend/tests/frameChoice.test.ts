import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import FrameCard from "../src/components/create/prompt/FrameCard";
import type { FramePreviewIndex } from "../src/components/create/prompt/FrameChoice";
import { GROUPS, optionsOf, readFrame, type Option } from "../src/components/create/prompt/frame";
import en from "../src/locales/en.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const words = en.create.frame;
const name = (option: Option) => option.label ?? words.opt[option.id as keyof typeof words.opt];
const closeUp = optionsOf("framing").find((option) => option.id === "closeUp")!;
const wideShot = optionsOf("framing").find((option) => option.id === "wideShot")!;
const closePreview = "./fixture-1";
const widePreview = "./fixture-2";
const initial = "a cat, close-up, Kodak Portra 400 film";
let root: Root;

async function mount(previews: FramePreviewIndex) {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t" });
  const changed = vi.fn<(text: string) => void>();
  function Card() {
    const [value, setValue] = useState(initial);
    return createElement(FrameCard, { value, previews, onChange: (text) => { changed(text); setValue(text); } });
  }
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(Card))));
  return changed;
}

afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

const click = (element: HTMLElement) => act(() => element.click());
const press = (key: string, target = document.activeElement!) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(event); });
  return event;
};
const trigger = () => document.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!;
const listbox = () => document.querySelector<HTMLElement>('[role="listbox"]')!;
const tiles = () => Array.from(listbox().querySelectorAll<HTMLButtonElement>('[role="option"]'));

describe("frame choices", () => {
  it("uses labelled native selects when no approved preview matches the group", async () => {
    const changed = await mount({ framing: new Map([["CLOSEUP", closePreview]]) });
    expect(trigger()).toBeNull();
    expect(document.querySelectorAll("select")).toHaveLength(GROUPS.length - 1);
    const select = Array.from(document.querySelectorAll("select"))
      .find((node) => node.labels?.[0].firstChild?.textContent === words.group.framing)!;
    expect(select.value).toBe(closeUp.id);
    expect(select.options[0].text).toBe(words.none);
    act(() => {
      select.value = wideShot.id;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(changed).toHaveBeenCalledExactlyOnceWith(`a cat, ${wideShot.phrase}, Kodak Portra 400 film`);
  });

  it("focuses the committed option, navigates without writing, and commits or clears by keyboard", async () => {
    const changed = await mount({ framing: new Map([[closeUp.id, closePreview], [wideShot.id, widePreview]]) });
    const button = trigger();
    expect(button.textContent).toBe(name(closeUp));
    expect(button.querySelector("img")?.getAttribute("src")).toBe(closePreview);
    await click(button);
    expect(button.getAttribute("aria-controls")).toBe(listbox().id);
    const label = document.getElementById(listbox().getAttribute("aria-labelledby")!)!;
    expect(label.textContent).toBe(words.group.framing);
    expect(listbox().getAttribute("aria-multiselectable")).toBeNull();
    const [none, previous, selected, next] = tiles();
    expect(document.activeElement).toBe(selected);
    expect(selected.getAttribute("aria-selected")).toBe("true");

    press("ArrowDown");
    expect(document.activeElement).toBe(next);
    press("ArrowUp");
    expect(document.activeElement).toBe(selected);
    press("ArrowLeft");
    expect(document.activeElement).toBe(previous);
    press("ArrowRight");
    expect(document.activeElement).toBe(selected);
    press("End");
    expect(document.activeElement).toBe(tiles().at(-1));
    press("Home");
    expect(document.activeElement).toBe(none);
    expect(none.getAttribute("aria-selected")).toBe("false");
    expect(selected.getAttribute("aria-selected")).toBe("true");
    press("Escape");
    expect(listbox()).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(changed).not.toHaveBeenCalled();

    await click(button);
    const wide = tiles().find((tile) => tile.textContent === name(wideShot))!;
    act(() => wide.focus());
    press("Enter");
    expect(changed).toHaveBeenCalledExactlyOnceWith(`a cat, ${wideShot.phrase}, Kodak Portra 400 film`);
    expect(listbox()).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(button.querySelector("img")?.getAttribute("src")).toBe(widePreview);
    await click(button);
    expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement?.textContent).toBe(name(wideShot));
    press("Home");
    expect(document.activeElement?.textContent).toBe(words.none);
    press(" ");
    expect(changed).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenLastCalledWith("a cat, Kodak Portra 400 film");
    expect(button.textContent).toBe(words.none);
  });

  it("lets Tab leave without committing and keeps missing or failed previews selectable", async () => {
    const changed = await mount({ framing: new Map([[wideShot.id, widePreview], ["CloseUp", closePreview]]) });
    const button = trigger();
    await click(button);
    const missing = tiles().find((tile) => tile.textContent === name(closeUp))!;
    const failed = tiles().find((tile) => tile.textContent === name(wideShot))!;
    expect(missing.querySelector("img")).toBeNull();
    const image = failed.querySelector("img")!;
    expect(image.getAttribute("alt")).toBe("");
    act(() => { image.dispatchEvent(new Event("error")); });
    expect(failed.querySelector("img")).toBeNull();
    expect(failed.firstElementChild?.className).toBe(missing.firstElementChild?.className);
    expect(tiles().every((tile) => tile.tabIndex === -1)).toBe(true);
    expect(press("Tab").defaultPrevented).toBe(false);
    const nextControl = button.parentElement!.nextElementSibling!.querySelector("select")!;
    act(() => nextControl.focus());
    expect(listbox()).toBeNull();
    expect(document.activeElement).toBe(nextControl);
    expect(changed).not.toHaveBeenCalled();

    await click(button);
    const wide = tiles().find((tile) => tile.textContent === name(wideShot))!;
    act(() => { wide.querySelector("img")!.dispatchEvent(new Event("error")); });
    await click(wide);
    expect(changed).toHaveBeenCalledExactlyOnceWith(`a cat, ${wideShot.phrase}, Kodak Portra 400 film`);
  });

  it.each(GROUPS.filter((group) => group !== "palette"))("joins %s preview tiles to the exact prompt option IDs", async (group) => {
    const options = optionsOf(group);
    const previews = new Map(options.map((option, index) => [option.id, `./fixture-${index}`]));
    const changed = await mount({ [group]: previews });

    for (const [index, option] of options.entries()) {
      await click(trigger());
      const tile = tiles()[index + 1];
      expect(tile.textContent).toBe(name(option));
      expect(tile.querySelector("img")?.getAttribute("src")).toBe(previews.get(option.id));
      await click(tile);
      const prompt = changed.mock.lastCall![0];
      expect(prompt).toContain(option.phrase);
      expect(readFrame(prompt)[group]).toBe(option.id);
    }
    expect(changed).toHaveBeenCalledTimes(options.length);
  });
});
