import { crc32, inflateSync } from "node:zlib";
import { createInstance } from "i18next";
import { act, createElement, createRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import previews from "../src/data/frame-previews.json";
import en from "../src/locales/en.json";
import { art } from "../src/lib/art";
import FrameCard from "../src/components/create/prompt/FrameCard";
import PromptBlock from "../src/components/create/prompt/PromptBlock";
import { EMPTY_FRAME, GROUPS, applyFrame, optionsOf, readFrame, type Frame } from "../src/components/create/prompt/frame";
import { nearestPalette } from "../src/components/create/prompt/palette";
import { usePromptUi } from "../src/components/create/prompt/promptUi";
import { useVariants } from "../src/components/create/prompt/variantsStore";

const only = (group: (typeof GROUPS)[number], id: string): Frame => ({ ...EMPTY_FRAME, [group]: id });
const previewGroups = GROUPS.filter((group) => group !== "palette");

describe("frame previews", () => {
  it("bundles exactly one distinct readable PNG for every non-palette option", () => {
    expect(Object.keys(previews).sort()).toEqual([...previewGroups].sort());
    const images = new Set<string>();
    for (const group of previewGroups) {
      const entries = Object.entries(previews[group]);
      expect(entries.map(([id]) => id).sort()).toEqual(optionsOf(group).map(({ id }) => id).sort());
      for (const [id, src] of entries) {
        expect(src, id).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/);
        const png = Buffer.from(src.slice("data:image/png;base64,".length), "base64");
        expect(png.subarray(0, 8).toString("hex"), id).toBe("89504e470d0a1a0a");
        expect(png.toString("ascii", 12, 16), id).toBe("IHDR");
        const width = png.readUInt32BE(16);
        const height = png.readUInt32BE(20);
        expect(width, id).toBeGreaterThan(1);
        expect(height, id).toBeGreaterThan(1);
        const data: Buffer[] = [];
        let last = "";
        for (let offset = 8; offset < png.length;) {
          const end = offset + 8 + png.readUInt32BE(offset);
          last = png.toString("ascii", offset + 4, offset + 8);
          expect(crc32(png.subarray(offset + 4, end)), id).toBe(png.readUInt32BE(end));
          if (last === "IDAT") data.push(png.subarray(offset + 8, end));
          offset = end + 4;
        }
        expect(last, id).toBe("IEND");
        const pixels = inflateSync(Buffer.concat(data));
        expect(pixels.length, id).toBe(height * (1 + 3 * width));
        expect(png.length, id).toBeLessThan(8192);
        const key = pixels.toString("base64");
        expect(images.has(key), id).toBe(false);
        images.add(key);
      }
    }
  });

  it("shows the bundled previews in PromptBlock and selects each group by keyboard", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: en } } });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const boxRef = createRef<HTMLTextAreaElement>();
    const originalCommand = document.execCommand;
    const changed = vi.fn<(text: string) => void>();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.spyOn(art, "styles").mockResolvedValue([]);
    vi.spyOn(art, "wildcards").mockResolvedValue({ wildcards: [], total: 0 });
    document.execCommand = vi.fn((command, _ui, text) => {
      expect(command).toBe("insertText");
      const box = boxRef.current!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    });

    function Prompt() {
      const [value, setValue] = useState("a cat");
      return createElement(PromptBlock, {
        boxRef, model: undefined, mode: false, value, placeholder: "",
        onChange: (text) => { changed(text); setValue(text); },
      });
    }

    try {
      await act(async () => root.render(createElement(I18nextProvider, { i18n, children: createElement(Prompt) })));
      const frameTab = [...host.querySelectorAll<HTMLButtonElement>(".cr-seg button")]
        .find((button) => button.textContent === en.create.prompt.viewFrame)!;
      act(() => frameTab.click());
      const triggers = [...host.querySelectorAll<HTMLButtonElement>(".pf-frame [aria-haspopup=listbox]")];
      expect(triggers).toHaveLength(previewGroups.length);
      expect(host.querySelector(".pf-frame select")).toBeNull();
      expect(host.querySelector(".pf-swatch")).not.toBeNull();
      const chosen: string[] = [];
      for (const [index, group] of previewGroups.entries()) {
        const trigger = triggers[index];
        act(() => trigger.click());
        const list = document.getElementById(trigger.getAttribute("aria-controls")!)!;
        const options = optionsOf(group);
        const sources = new Map(Object.entries(previews[group]));
        const buttons = [...list.querySelectorAll<HTMLButtonElement>('[role="option"]')];
        expect(buttons).toHaveLength(options.length + 1);
        buttons.slice(1).forEach((button, at) => {
          const option = options[at];
          expect(button.textContent).toBe(option.label ?? i18n.t(`create.frame.opt.${option.id}`));
          expect(button.querySelector("img")?.getAttribute("src")).toBe(sources.get(option.id));
        });
        expect(document.activeElement).toBe(buttons[0]);
        act(() => buttons[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
        expect(document.activeElement).toBe(buttons[1]);
        act(() => buttons[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
        chosen.push(options[0].phrase);
        expect(changed).toHaveBeenCalledTimes(index + 1);
        expect(changed).toHaveBeenLastCalledWith(["a cat", ...chosen].join(", "));
        expect(trigger.querySelector("img")?.getAttribute("src")).toBe(sources.get(options[0].id));
        expect(document.activeElement).toBe(trigger);
      }
    } finally {
      act(() => root.unmount());
      host.remove();
      document.execCommand = originalCommand;
      usePromptUi.setState(usePromptUi.getInitialState(), true);
      useVariants.getState().check(null);
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it("retries a selected preview at the same URL and clears its error only after that tile loads", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: en } } });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const cameras = optionsOf("camera");
    const [camera] = cameras;
    const src = "./fixture-frame-preview";
    const previews = { camera: new Map(cameras.map(({ id }) => [id, src])) };
    const changed = vi.fn<(text: string) => void>();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

    function Card() {
      const [value, setValue] = useState("a cat");
      return createElement(FrameCard, {
        value, previews,
        onChange: (text) => { changed(text); setValue(text); },
      });
    }

    try {
      await act(async () => root.render(createElement(I18nextProvider, { i18n, children: createElement(Card) })));
      const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!;
      act(() => trigger.click());
      const list = document.getElementById(trigger.getAttribute("aria-controls")!)!;
      const [none, tile] = list.querySelectorAll<HTMLButtonElement>('[role="option"]');
      const firstImage = tile.querySelector("img")!;
      expect(firstImage.getAttribute("src")).toBe(src);
      act(() => firstImage.dispatchEvent(new Event("error")));
      const alert = host.querySelector(".pf-frame [role=alert]")!;
      expect(alert.textContent).toBe(en.canvas.drop.invalidImage);
      expect(tile.getAttribute("aria-describedby")).toBe(alert.id);
      expect(tile.querySelector("img")).toBeNull();

      act(() => none.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
      expect(document.activeElement).toBe(tile);
      act(() => tile.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
      const phrase = `a cat, ${camera.phrase}`;
      expect(changed).toHaveBeenCalledExactlyOnceWith(phrase);
      expect(document.activeElement).toBe(trigger);
      expect(trigger.getAttribute("aria-describedby")).toBe(alert.id);
      expect(trigger.querySelector("img")).toBeNull();

      act(() => trigger.click());
      const reopenedList = document.getElementById(trigger.getAttribute("aria-controls")!)!;
      expect(reopenedList).not.toBe(list);
      const selected = reopenedList.querySelector<HTMLButtonElement>('[aria-selected="true"]')!;
      expect(selected.textContent).toBe(tile.textContent);
      expect(document.activeElement).toBe(selected);
      const retriedImage = selected.querySelector("img")!;
      expect(retriedImage).not.toBe(firstImage);
      expect(retriedImage.getAttribute("src")).toBe(src);
      expect(trigger.querySelector("img")).toBeNull();
      expect(trigger.getAttribute("aria-describedby")).toBe(alert.id);

      const otherImage = selected.nextElementSibling!.querySelector("img")!;
      expect(otherImage.getAttribute("src")).toBe(src);
      act(() => otherImage.dispatchEvent(new Event("load")));
      expect(trigger.querySelector("img")).toBeNull();
      expect(trigger.getAttribute("aria-describedby")).toBe(alert.id);

      act(() => retriedImage.dispatchEvent(new Event("load")));
      expect(host.querySelector(".pf-frame [role=alert]")).toBeNull();
      expect(trigger.getAttribute("aria-describedby")).toBeNull();
      expect(trigger.querySelector("img")?.getAttribute("src")).toBe(src);
      expect(selected.getAttribute("aria-selected")).toBe("true");
      expect(document.activeElement).toBe(selected);
      act(() => selected.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      expect(document.activeElement).toBe(trigger);
      expect(changed).toHaveBeenCalledExactlyOnceWith(phrase);
    } finally {
      act(() => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  });
});

describe("frame card", () => {
  it("round-trips every option of every group", () => {
    for (const group of GROUPS) {
      for (const option of optionsOf(group)) {
        const frame = only(group, option.id);
        expect(readFrame(applyFrame("a cat on a roof", frame))).toEqual(frame);
      }
    }
  });
  it("round-trips a card with every group filled", () => {
    const frame = Object.fromEntries(GROUPS.map((group) => [group, optionsOf(group)[1].id])) as Frame;
    expect(readFrame(applyFrame("a cat", frame))).toEqual(frame);
  });
  it("phrases are unique, so a text names one option", () => {
    const phrases = GROUPS.flatMap((group) => optionsOf(group).map((option) => option.phrase.toLowerCase()));
    expect(new Set(phrases).size).toBe(phrases.length);
  });
  it("keeps what the person wrote and puts the card's words last", () => {
    expect(applyFrame("a cat on a roof", only("framing", "closeUp"))).toBe("a cat on a roof, close-up");
    expect(applyFrame("a cat on a roof.", only("framing", "closeUp"))).toBe("a cat on a roof. close-up");
  });
  it("changes a group without touching the rest of the text", () => {
    const first = applyFrame("a cat, soft light", { ...EMPTY_FRAME, framing: "closeUp", film: "portra" });
    const second = applyFrame(first, { ...EMPTY_FRAME, framing: "wideShot", film: "portra" });
    expect(second).toBe("a cat, soft light, wide shot, Kodak Portra 400 film");
  });
  it("clears the card's words with their commas", () => {
    expect(applyFrame("a cat, close-up, f/1.8, on a roof", EMPTY_FRAME)).toBe("a cat, on a roof");
  });
  it("reads a phrase the person typed", () => {
    expect(readFrame("portrait, 85 mm, f/1.4, golden hour light").focal).toBe("mm85");
    expect(readFrame("portrait, 85 mm, f/1.4, golden hour light").aperture).toBe("f14");
  });
  it("does not read a shorter phrase inside a longer one", () => {
    expect(readFrame("extreme close-up of an eye").framing).toBe("extremeCloseUp");
    expect(readFrame("f/4.5 aperture").aperture).toBeNull();
  });
  it("does not read a phrase inside a comment, and does not extend a comment", () => {
    expect(readFrame("a cat // close-up").framing).toBeNull();
    const made = applyFrame("a cat\n// a note", only("framing", "closeUp"));
    expect(made).toBe("a cat\n// a note\nclose-up");
    expect(readFrame(made).framing).toBe("closeUp");
  });
  it("replaces a group's phrase where it stands", () => {
    expect(applyFrame("close-up of a cat, soft light", { ...readFrame("close-up of a cat, soft light"), framing: "wideShot" })).toBe("wide shot of a cat, soft light");
  });
  it("leaves every example prompt as written when an unrelated group is added", () => {
    const texts = [...Object.values(en.create.examples), en.create.empty.example1, en.create.empty.example2];
    for (const text of texts) {
      const free = GROUPS.find((group) => readFrame(text)[group] === null)!;
      const option = optionsOf(free)[0];
      expect(applyFrame(text, { ...readFrame(text), [free]: option.id })).toBe(`${text}, ${option.phrase}`);
    }
  });
  it("leaves the words of every example when its own group is cleared", () => {
    for (const text of Object.values(en.create.examples)) {
      const frame = readFrame(text);
      for (const group of GROUPS) {
        if (frame[group] === null) continue;
        const made = applyFrame(text, { ...frame, [group]: null });
        expect(readFrame(made)[group]).toBeNull();
        expect(made.length).toBeLessThan(text.length);
      }
    }
  });
  it("writes the words in the order the card's groups are filled, each as its own phrase", () => {
    const made = applyFrame("a cat", { ...EMPTY_FRAME, film: "portra", camera: "leicaM6" });
    expect(made).toBe("a cat, shot on a Leica M6, Kodak Portra 400 film");
  });
  it("has colour grade and palette groups, and every palette shows swatches", () => {
    expect(GROUPS).toContain("grade");
    expect(GROUPS).toContain("palette");
    for (const option of optionsOf("palette")) expect(option.swatch?.length).toBeGreaterThan(1);
    expect(readFrame(applyFrame("a cat", { ...EMPTY_FRAME, grade: "gradeTealOrange", palette: "paletteTealOrange" }))).toMatchObject({ grade: "gradeTealOrange", palette: "paletteTealOrange" });
  });
  it("leaves no space at the start when a phrase at the very start is cleared", () => {
    expect(applyFrame("close-up of a cat", EMPTY_FRAME)).toBe("of a cat");
    expect(applyFrame("close-up, a cat", EMPTY_FRAME)).toBe("a cat");
  });
});

describe("palette from a picture", () => {
  const solid = (r: number, g: number, b: number, pixels = 64) => {
    const data = new Uint8ClampedArray(pixels * 4);
    for (let at = 0; at < data.length; at += 4) data.set([r, g, b, 255], at);
    return data;
  };
  it("takes the palette whose swatch is closest to the picture's colours", () => {
    expect(nearestPalette(solid(240, 150, 60))).toBe("paletteTealOrange");
    expect(nearestPalette(solid(20, 20, 20))).toBe("paletteMono");
    expect(nearestPalette(solid(184, 147, 47))).toBe("paletteGold");
    expect(nearestPalette(solid(255, 40, 215))).toBe("paletteNeon");
  });
  it("gives nothing for a picture without visible pixels", () => {
    expect(nearestPalette(new Uint8ClampedArray(16))).toBeNull();
  });
});

describe("same frame under four lights", () => {
  it("changes only the light phrase and keeps the rest", async () => {
    const { lightVariants, FOUR_LIGHTS } = await import("../src/components/create/prompt/frame");
    const text = "a cat, golden hour light, Kodak Portra 400 film";
    const variants = lightVariants(text);
    expect(variants).toHaveLength(FOUR_LIGHTS.length);
    expect(new Set(variants).size).toBe(4);
    for (const variant of variants) {
      expect(variant).toContain("a cat");
      expect(variant).toContain("Kodak Portra 400 film");
      expect(readFrame(variant).film).toBe("portra");
    }
    expect(variants.map((variant) => readFrame(variant).light)).toEqual([...FOUR_LIGHTS]);
  });
});
