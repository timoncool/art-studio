import { createElement, createRef, Fragment, useState, act } from "react";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import PromptField, { PromptBudget } from "../src/components/create/prompt/PromptField";
import { art, type Composed, type ModelCard, type PromptAsk } from "../src/lib/art";
import { useCreate } from "../src/components/create/createStore";
import { useLora } from "../src/components/create/sections/lora/store";
import { type Entry } from "../src/components/create/sections/lora/logic";
import { useStyle } from "../src/components/create/sections/style/store";
import en from "../src/locales/en.json";
import { editText } from "../src/components/create/prompt/edit";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const i18n = createInstance();
beforeAll(async () => {
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
});

describe("PromptField as a combobox", () => {
  let host: HTMLDivElement;
  let root: Root;
  const box = createRef<HTMLTextAreaElement>();

  const Harness = () => {
    const [value, setValue] = useState("");
    return createElement(PromptField, { boxRef: box, value, onChange: setValue, placeholder: "Prompt", wildcards: ["colors", "coffee"] });
  };

  beforeEach(async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("[]")));
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(createElement(I18nextProvider, { i18n }, createElement(Harness)));
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = "";
  });

  const type = (text: string) => {
    const field = box.current!;
    act(() => {
      field.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(field, text);
      field.setSelectionRange(text.length, text.length);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const press = (key: string) => act(() => { box.current!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });

  it("is a combobox that owns the listbox, and names the highlighted option", () => {
    expect(box.current!.getAttribute("role")).toBe("combobox");
    expect(box.current!.getAttribute("aria-expanded")).toBe("false");
    type("a cat __co");
    expect(box.current!.getAttribute("aria-expanded")).toBe("true");
    const list = document.getElementById(box.current!.getAttribute("aria-controls")!)!;
    expect(list.getAttribute("role")).toBe("listbox");
    const options = [...list.querySelectorAll("[role=option]")];
    expect(options.map((option) => option.textContent)).toEqual(["__colors__", "__coffee__"].map((text) => text + en.create.prompt.kindWildcard));
    expect(box.current!.getAttribute("aria-activedescendant")).toBe(options[0].id);
    expect(options[0].getAttribute("aria-selected")).toBe("true");
  });

  it("flashes for a shown replacement (dice, clear, guide) but not for typing or a plain edit", () => {
    const original = document.execCommand;
    document.execCommand = (_command: string, _ui?: boolean, text?: string) => {
      const field = box.current!;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(field, text ?? "");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    };
    try {
      type("typed by hand");
      expect(host.querySelector(".pf")!.classList.contains("lit")).toBe(false);
      act(() => { editText(box.current, 0, 13, "a plain edit", false); });
      expect(host.querySelector(".pf")!.classList.contains("lit")).toBe(false);
      act(() => { editText(box.current, 0, 12, "from the dice", true); });
      expect(host.querySelector(".pf")!.classList.contains("lit")).toBe(true);
      expect(box.current!.value).toBe("from the dice");
    } finally {
      document.execCommand = original;
    }
  });

  it("refuses without changing anything when the browser refuses the command", () => {
    const original = document.execCommand;
    document.execCommand = () => false;
    try {
      type("kept");
      expect(editText(box.current, 0, 4, "lost", true)).toBe(false);
      expect(box.current!.value).toBe("kept");
    } finally {
      document.execCommand = original;
    }
  });

  it("moves the active option with the arrow keys and closes on Escape", () => {
    type("__co");
    press("ArrowDown");
    const list = document.getElementById(box.current!.getAttribute("aria-controls")!)!;
    const options = [...list.querySelectorAll("[role=option]")];
    expect(box.current!.getAttribute("aria-activedescendant")).toBe(options[1].id);
    expect(options[1].getAttribute("aria-selected")).toBe("true");
    press("Escape");
    expect(box.current!.getAttribute("aria-expanded")).toBe("false");
    expect(box.current!.hasAttribute("aria-activedescendant")).toBe(false);
  });
});

describe("the effective prompt length", () => {
  let host: HTMLDivElement;
  let root: Root;
  const box = createRef<HTMLTextAreaElement>();
  const model: ModelCard = {
    id: "mock", name: "Mock", engine: "mock", engine_name: "Mock", family: "mock", place: "local", unavailable: null, components: [],
    caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: true, negative_prompt: false, preview: false, cancel: true, upscale: false },
    defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
    size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
  };
  const entry: Entry = { asset: "enabled", name: "Enabled", family: "mock", base: null, enabled: true, autoOff: false, weight: 0.75, triggers: ["iris"] };
  const draft = "kite 🧑‍🎨 # private note";

  const render = (chosen = model, value = draft) => act(() => {
    root.render(createElement(I18nextProvider, { i18n }, createElement(Fragment, null,
      createElement(PromptField, { boxRef: box, value, onChange: () => undefined, placeholder: "Prompt" }),
      createElement(PromptBudget, { model: chosen, value }),
    )));
  });
  const waitForSample = () => act(async () => { await vi.advanceTimersByTimeAsync(350); });
  const status = () => host.querySelector("[role=status]")?.textContent;

  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    useLora.setState({ entries: [] });
    useStyle.setState({ chosen: [] });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    host.remove();
  });

  it("counts composed characters with styles and enabled LoRA triggers, leaving the draft intact", async () => {
    const requests: { ask: PromptAsk; automatic: string | null }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (!url.endsWith("/prompts/compose")) return Response.json([]);
      const ask = JSON.parse(init.body as string) as PromptAsk;
      requests.push({ ask, automatic: new Headers(init.headers).get("x-hub-skip") });
      return Response.json({ seed: ask.seed, prompt: ask.styles?.length ? "ink " + ask.prompt : ask.prompt });
    });

    render();
    await waitForSample();
    expect(status()).toContain("6 characters");

    act(() => {
      useStyle.setState({ chosen: ["ink"] });
      useLora.setState({ entries: [entry, { ...entry, asset: "disabled", enabled: false, triggers: ["excluded"] }] });
    });
    expect(status()).toContain("Measuring the prompt sample");
    await waitForSample();

    expect(requests).toEqual([
      { ask: { model: "mock", prompt: "kite 🧑‍🎨", seed: 0 }, automatic: "1" },
      { ask: { model: "mock", prompt: "kite 🧑‍🎨, iris", styles: ["ink"], seed: 0 }, automatic: "1" },
    ]);
    expect(status()).toContain("16 characters");
    expect(status()).toContain("Encoder token budget unavailable");
    expect(status()).not.toMatch(/16\s*tokens|truncated/i);
    expect(box.current?.value).toBe(draft);

    await art.compose(requests[1].ask);
    expect(requests[2].automatic).toBeNull();
  });

  it("clears an old sample immediately and ignores its late reply after switching models", async () => {
    vi.stubGlobal("fetch", async () => Response.json([]));
    let oldReply!: (answer: Composed) => void;
    const compose = vi.spyOn(art, "compose")
      .mockImplementationOnce(() => new Promise((resolve) => { oldReply = resolve; }))
      .mockResolvedValueOnce({ seed: 0, prompt: "new" })
      .mockRejectedValueOnce(new Error("service unavailable"));

    render();
    await waitForSample();
    render({ ...model, id: "second" });
    await waitForSample();
    expect(compose.mock.calls.map(([ask]) => ask.model)).toEqual(["mock", "second"]);
    expect(status()).toContain("3 characters");
    await act(async () => { oldReply({ seed: 0, prompt: "a much older reply" }); });
    expect(status()).toContain("3 characters");

    render({ ...model, id: "third" });
    expect(status()).not.toContain("3 characters");
    await waitForSample();
    expect(status()).toContain("Prompt sample length unavailable");
    expect(status()).toContain("Encoder token budget unavailable");
  });

  it("keeps the current positive and negative draft when a previous model's compose rejects late", async () => {
    vi.stubGlobal("fetch", async () => Response.json([]));
    let rejectOldSample!: (error: Error) => void;
    const compose = vi.spyOn(art, "compose")
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectOldSample = reject; }))
      .mockResolvedValueOnce({ seed: 0, prompt: "new" });
    const previousNegative = useCreate.getState().negative;
    const first = { ...model, caps: { ...model.caps, negative_prompt: true } };
    const currentPrompt = "a new kite";
    const currentNegative = "heavy clouds";

    try {
      act(() => useCreate.setState({ negative: "fog" }));
      render(first);
      await waitForSample();
      expect(compose).toHaveBeenCalledWith(expect.objectContaining({ model: first.id, negative: "fog" }), { automatic: true });

      act(() => useCreate.setState({ negative: currentNegative }));
      render({ ...first, id: "second" }, currentPrompt);
      await waitForSample();
      expect(compose).toHaveBeenLastCalledWith(expect.objectContaining({ model: "second", prompt: currentPrompt, negative: currentNegative }), { automatic: true });
      expect(status()).toContain("3 characters");
      const currentStatus = status();

      await act(async () => { rejectOldSample(new Error("service unavailable")); });

      expect(box.current!.value).toBe(currentPrompt);
      expect(useCreate.getState().negative).toBe(currentNegative);
      expect(status()).toBe(currentStatus);
    } finally {
      act(() => useCreate.setState({ negative: previousNegative }));
    }
  });
});
