import { createElement, createRef, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, ArtError, type ModelCard, type PromptStyle } from "../src/lib/art";
import { useCreate } from "../src/components/create/createStore";
import Body from "../src/components/create/sections/style/Body";
import Picker from "../src/components/create/sections/style/Picker";
import { useStyle } from "../src/components/create/sections/style/store";
import { useVariants } from "../src/components/create/prompt/variantsStore";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const style = (id: string, more: Partial<PromptStyle> = {}): PromptStyle => ({ id, name: id.toUpperCase(), prompt: `${id} words`, builtin: false, favorite: false, has_cover: false, ...more });

describe("the style picker", () => {
  let host: HTMLDivElement;
  let root: Root;
  const anchor = createRef<HTMLButtonElement>();

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    useStyle.setState({ chosen: [], list: [style("ink"), style("gold")], phase: "ready", error: null, queuing: false, subject: "" });
    vi.spyOn(art, "styles").mockResolvedValue([style("ink"), style("gold")]);
    act(() => root.render(createElement("div", null, createElement("button", { ref: anchor }), createElement(Picker, { anchor, onClose: () => {} }))));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("combines inline category, prompt search and favorites without choosing a style", async () => {
    const ink = style("builtin-ink-drawing", { builtin: true, prompt: "blue strokes" });
    const save = vi.spyOn(art, "updateStyle").mockResolvedValue({ ...ink, favorite: true });
    act(() => {
      useStyle.setState({ list: [ink, style("builtin-watercolor", { builtin: true }), style("custom", { prompt: "blue" })] });
      root.render(createElement(Body, { model: undefined }));
    });
    const category = host.querySelector<HTMLSelectElement>(".cr-category")!;
    act(() => { category.value = "drawing"; category.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(host.querySelectorAll(".st-pick")).toHaveLength(2);
    const input = host.querySelector<HTMLInputElement>('[type="search"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "blue");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelectorAll(".st-pick")).toHaveLength(1);
    await act(async () => host.querySelector<HTMLButtonElement>(".st-inline-card .cr-icon")!.click());
    expect(save).toHaveBeenCalledWith(ink.id, { favorite: true });
    expect(useStyle.getState().chosen).toEqual([]);
    act(() => host.querySelector<HTMLButtonElement>(".cr-catalog-search .cr-icon")!.click());
    expect(host.querySelector(".st-pick")?.textContent).toBe(ink.name);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "no match");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelectorAll(".st-pick")).toHaveLength(0);
    act(() => host.querySelector<HTMLButtonElement>(".st-body > .cr-chip")!.click());
    expect(category.value).toBe("all");
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(host.querySelectorAll(".st-pick")).toHaveLength(3);
    expect(useStyle.getState().chosen).toEqual([]);
  });

  it("shows the refusal when a style cannot be liked, and leaves the star as it was", async () => {
    vi.spyOn(art, "updateStyle").mockRejectedValue(new ArtError("prompts_failed", "The styles file could not be written.", {}));
    const star = document.querySelector<HTMLButtonElement>(".st-side .cr-icon")!;
    await act(async () => { star.click(); });
    expect(document.querySelector(".pf-fault")?.textContent).toContain("The styles file could not be written.");
    expect(star.getAttribute("aria-pressed")).toBe("false");
  });

  it("turns the buttons that make pictures off while the pictures are being queued", () => {
    const buttons = () => [...document.querySelectorAll<HTMLButtonElement>(".st-acts button")].filter((one) => one.textContent?.startsWith("Make "));
    expect(buttons()).toHaveLength(2);
    act(() => useStyle.setState({ queuing: true }));
    expect(buttons().every((one) => one.disabled)).toBe(true);
  });

  it("keeps the picked style through a model switch and only loads the active model's confirmed picture", () => {
    const { models, modelId } = useCreate.getState();
    const first = { id: "m1", name: "Model one" } as ModelCard;
    const second = { id: "m2", name: "Model two" } as ModelCard;
    const ink = style("ink", { has_cover: true, cover: { model: first.id, subject: "a lighthouse" } });
    const card = () => document.querySelector<HTMLButtonElement>(".st-pick")!;
    const image = () => card().querySelector("img");
    const state = () => card().querySelector(".st-state")?.textContent;

    try {
      act(() => {
        useCreate.setState({ models: [first, second], modelId: first.id });
        useStyle.setState({ list: [ink] });
      });
      expect(image()?.getAttribute("src")).toBe(art.styleCoverUrl(ink, useStyle.getState().covers.ink));
      card().focus();
      expect(document.activeElement).toBe(card());
      act(() => card().click());

      act(() => useCreate.setState({ modelId: second.id }));
      expect(image()).toBeNull();
      expect(state()).toBe("Picture made with another model");
      expect(card().getAttribute("aria-pressed")).toBe("true");
      expect(document.activeElement).toBe(card());

      act(() => useStyle.setState({ list: [{ ...ink, preview_job: "preview-m2" }] }));
      expect(image()).toBeNull();
      expect(state()).toBe("Picture is being made");

      const ready = { ...ink, cover: { model: second.id, subject: "a lighthouse" } };
      act(() => useStyle.setState({ list: [ready] }));
      expect(image()?.getAttribute("src")).toBe(art.styleCoverUrl(ready, useStyle.getState().covers.ink));
      expect(card().getAttribute("aria-pressed")).toBe("true");

      act(() => useCreate.setState({ modelId: null }));
      expect(image()).toBeNull();
      expect(state()).toBe("No picture yet");
    } finally {
      act(() => useCreate.setState({ models, modelId }));
    }
  });

  it("keeps a legacy picture out of the picker while allowing a preview for the selected model", async () => {
    const { models, modelId } = useCreate.getState();
    const model = { id: "m1", name: "Model one" } as ModelCard;
    const ink = style("ink", { has_cover: true });
    const preview = vi.spyOn(art, "previewStyle").mockResolvedValue({ style: "ink", task: {} as never });
    try {
      act(() => {
        useCreate.setState({ models: [model], modelId: model.id });
        useStyle.setState({ list: [ink] });
      });
      expect(document.querySelector(".st-cover img")).toBeNull();
      expect(document.querySelector(".st-state")?.textContent).toBe("No picture yet");
      const make = [...document.querySelectorAll<HTMLButtonElement>(".st-acts button")]
        .find((button) => button.textContent === "Make pictures (1)")!;
      expect(make.disabled).toBe(false);
      await act(async () => { make.click(); });
      expect(preview).toHaveBeenCalledExactlyOnceWith("ink", { model: model.id, subject: undefined });
    } finally {
      act(() => useCreate.setState({ models, modelId }));
    }
  });

  it("stops a preview batch when the model changes while the first request is outstanding", async () => {
    const { models, modelId } = useCreate.getState();
    const first = { id: "m1", name: "Model one" } as ModelCard;
    const second = { id: "m2", name: "Model two" } as ModelCard;
    const make = () => document.querySelector<HTMLButtonElement>(".st-acts button")!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const preview = vi.spyOn(art, "previewStyle")
      .mockResolvedValue({ style: "gold", task: {} as never })
      .mockImplementationOnce(async () => {
        await gate;
        return { style: "ink", task: {} as never };
      });
    vi.mocked(art.styles).mockResolvedValue([style("ink", { preview_job: "preview-m1" }), style("gold")]);

    try {
      act(() => useCreate.setState({ models: [first, second], modelId: first.id }));
      expect(make().textContent).toBe("Make pictures (2)");
      act(() => make().click());
      expect(preview).toHaveBeenCalledTimes(1);
      expect(preview).toHaveBeenCalledWith("ink", { model: first.id, subject: undefined });

      act(() => useCreate.setState({ modelId: second.id }));
      await act(async () => { release(); });
      expect(preview).toHaveBeenCalledTimes(1);
      expect(useStyle.getState()).toMatchObject({ queuing: false, renderError: null });
      expect(document.querySelector(".st-state")?.textContent).toBe("Picture is being made");

      expect(make().disabled).toBe(false);
      await act(async () => { make().click(); });
      expect(preview).toHaveBeenCalledTimes(2);
      expect(preview).toHaveBeenLastCalledWith("gold", { model: second.id, subject: undefined });
    } finally {
      act(() => useCreate.setState({ models, modelId }));
    }
  });

  it("says no style is liked yet and gives the filters back by a button", () => {
    const liked = [...document.querySelectorAll<HTMLButtonElement>(".st-bar button")].find((one) => one.textContent?.includes("Liked"))!;
    act(() => liked.click());
    expect(document.querySelectorAll(".st-card")).toHaveLength(0);
    const empty = document.querySelector(".st-pop p.st-muted")!;
    expect(empty.textContent).toContain("No style is liked yet");
    expect(empty.textContent).not.toContain("\"\"");
    const reset = empty.querySelector("button")!;
    expect(reset.textContent).toBe("Reset the filters");
    act(() => reset.click());
    expect(document.querySelectorAll(".st-card")).toHaveLength(2);
    expect(liked.getAttribute("aria-pressed")).toBe("false");
  });

  it("quotes the search when the search empties the list, and the reset clears it", () => {
    const search = document.querySelector<HTMLInputElement>(".st-search input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "zzz");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const empty = document.querySelector(".st-pop p.st-muted")!;
    expect(empty.textContent).toContain("Nothing for “zzz”.");
    act(() => empty.querySelector("button")!.click());
    expect(search.value).toBe("");
    expect(document.querySelectorAll(".st-card")).toHaveLength(2);
  });

  it("checks the prompt again when a chosen style is fixed in its editor, so the style's fault stops blocking the launch", async () => {
    const asked = { prompt: "a kite", styles: ["ink"] };
    useVariants.setState({ asked, phase: "error", fault: { code: "style_syntax", detail: "The brace is not closed.", field: "style", position: null, line: null, column: null }, failure: null, open: false, launch: "random" });
    act(() => useStyle.setState({ chosen: ["ink"] }));
    vi.spyOn(art, "updateStyle").mockResolvedValue(style("ink"));
    const variants = vi.spyOn(art, "variants").mockResolvedValue({ total: 2, capped: false, variants: [] });
    const pencil = document.querySelectorAll<HTMLButtonElement>(".st-side .cr-icon")[1];
    act(() => pencil.click());
    const save = document.querySelector<HTMLButtonElement>(".st-editor button[type=submit]")!;
    await act(async () => { save.click(); });
    expect(art.updateStyle).toHaveBeenCalledWith("ink", expect.objectContaining({ prompt: "ink words" }));
    expect(variants).toHaveBeenCalledWith(expect.objectContaining({ prompt: "a kite", styles: ["ink"] }));
    expect(useVariants.getState()).toMatchObject({ phase: "ready", fault: null, failure: null, total: 2 });
  });

  it("saves the styles as a file in the format asked for", async () => {
    vi.spyOn(art, "exportStyles").mockResolvedValue({ format: "json", count: 2, text: "[]" });
    const url = vi.fn(() => "blob:styles");
    Object.assign(URL, { createObjectURL: url, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const button = [...document.querySelectorAll<HTMLButtonElement>(".st-acts button")].find((one) => one.textContent?.includes("Export json"))!;
    await act(async () => { button.click(); });
    expect(art.exportStyles).toHaveBeenCalledWith("json");
    expect(url).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
  });
});
