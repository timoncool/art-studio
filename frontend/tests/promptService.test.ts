import { createElement, createRef, act, useState } from "react";
import { createInstance } from "i18next";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import { art, type ModelCard } from "../src/lib/art";
import PromptBlock from "../src/components/create/prompt/PromptBlock";
import { bundledSource, rollWithBundled, serviceSource } from "../src/components/create/prompt/dice";
import { usePromptUi } from "../src/components/create/prompt/promptUi";
import { useWildcardNames, type WildcardNames } from "../src/components/create/prompt/wildcardNames";
import { WILDCARDS_CHANGED } from "../src/lib/mcpBridge";
import en from "../src/locales/en.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const asked: { url: string; init: RequestInit }[] = [];
const service = (answer: (url: string) => Response) => {
  asked.length = 0;
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    asked.push({ url: String(url), init });
    return Promise.resolve(answer(String(url)));
  });
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => vi.unstubAllGlobals());

describe("the prompt clients of the studio", () => {
  it("asks for ready prompts, composes, counts variants and lists wildcards on the service's routes", async () => {
    service((url) => json(url.includes("/prompts/random") ? { language: "ru", prompts: ["a"], syntax: [] } : url.includes("/prompts/wildcards") ? { wildcards: [{ name: "colors", count: 3 }], total: 1 } : { total: 2, capped: false, variants: [] }));
    expect((await art.randomPrompts({ count: 4, lang: "ru" })).prompts).toEqual(["a"]);
    expect(asked[0].url).toMatch(/\/prompts\/random\?count=4&lang=ru$/);
    await art.compose({ prompt: "{a|b}", seed: 3 });
    expect(asked[1].url).toMatch(/\/prompts\/compose$/);
    expect(asked[1].init.method).toBe("POST");
    expect(JSON.parse(asked[1].init.body as string)).toEqual({ prompt: "{a|b}", seed: 3 });
    await art.variants({ prompt: "{a|b}", first: 5 });
    expect(asked[2].url).toMatch(/\/prompts\/variants$/);
    expect((await art.wildcards({ text: "col", limit: 10 })).wildcards).toEqual([{ name: "colors", count: 3 }]);
    expect(asked[3].url).toMatch(/\/prompts\/wildcards\?text=col&limit=10$/);
    await art.wildcard("a/b");
    expect(asked[4].url).toMatch(/\/prompts\/wildcards\/one\?name=a%2Fb$/);
  });
});

describe("the dice", () => {
  const bundled = bundledSource(["own example"], () => "");

  it("takes the studio's prompt, not the one in the field, and shows no failure", async () => {
    const ask = async () => ({ prompts: ["same", "other"] });
    const rolled = await rollWithBundled(serviceSource(ask, "en", () => "same"), bundled);
    expect(rolled).toEqual({ text: "other", serviceFailure: null });
  });

  it("puts a bundled example in only when the studio answers an error, and hands the error back", async () => {
    service(() => json({ error: "bad_request", detail: "lang: one of en" }, 400));
    const rolled = await rollWithBundled(serviceSource(art.randomPrompts, "xx", () => ""), bundled);
    expect(rolled.text).toBe("own example");
    expect(rolled.serviceFailure).toBeInstanceOf(Error);
    expect((rolled.serviceFailure as Error).message).toBe("lang: one of en");
  });

  it("treats a studio that gives no text as a failure too", async () => {
    const rolled = await rollWithBundled(serviceSource(async () => ({ prompts: [] }), "en", () => ""), bundled);
    expect(rolled.text).toBe("own example");
    expect(rolled.serviceFailure).not.toBeNull();
  });

  it("keeps the current prompt when a dice response is stale", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: en } } });
    type Samples = Awaited<ReturnType<typeof art.randomPrompts>>;
    const pending: { resolve: (samples: Samples) => void; reject: (error: Error) => void }[] = [];
    const failure = new Error("Dice service unavailable");
    const ask = vi.spyOn(art, "randomPrompts").mockImplementation(() =>
      new Promise((resolve, reject) => pending.push({ resolve, reject })),
    );
    service((url) => {
      if (url.includes("/prompts/wildcards")) return json({ wildcards: [], total: 0 });
      if (url.includes("/prompts/variants")) return json({ total: 1, capped: false, variants: [] });
      if (url.includes("/prompts/compose")) return json({ prompt: "draft", seed: 0 });
      return json([]);
    });
    const model: ModelCard = {
      id: "mock", name: "Mock", engine: "mock", engine_name: "Mock", family: "mock",
      place: "local", unavailable: null, components: [], params: [],
      caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: true, preview: false, cancel: true, upscale: false },
      defaults: { width: 1024, height: 1024, steps: 20, guidance: 4, sampler: null, scheduler: null },
      size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 },
    };
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const boxRef = createRef<HTMLTextAreaElement>();
    function Prompt({ model, mode }: { model?: ModelCard; mode: boolean }) {
      const [value, onChange] = useState("draft");
      return createElement(PromptBlock, { boxRef, model, mode, value, onChange, placeholder: "Prompt" });
    }
    const render = (model?: ModelCard, mode = false) => act(async () => {
      root.render(createElement(I18nextProvider, { i18n, children: createElement(Prompt, { model, mode }) }));
    });
    const input = (text: string) => {
      const box = boxRef.current!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const button = (label: string) => Array.from(host.querySelectorAll("button")).find(
      (one) => one.getAttribute("aria-label") === label || one.textContent === label,
    );
    const roll = () => act(async () => button("A random ready prompt")!.click());
    const reply = (request: number, text: string) => act(async () => {
      pending[request].resolve({ language: "en", prompts: [text], syntax: [] });
    });
    const reject = (request: number) => act(async () => {
      ask.mockRejectedValueOnce(failure);
      pending[request].reject(failure);
    });
    const original = document.execCommand;
    const edit = vi.fn((_command: string, _ui?: boolean, text?: string) => {
      input(text!);
      return true;
    });
    document.execCommand = edit;
    const ui = usePromptUi.getState();
    let mounted = true;
    try {
      await render();
      await roll();
      await roll();
      await reply(1, "newer");
      expect(boxRef.current!.value).toBe("newer");
      const undo = usePromptUi.getState().undo;
      expect(undo).toMatchObject({ text: "draft" });
      await reply(0, "older");
      expect(boxRef.current!.value).toBe("newer");
      expect(usePromptUi.getState().undo).toBe(undo);
      expect(edit).toHaveBeenCalledTimes(1);
      await act(async () => button("Undo")!.click());
      expect(boxRef.current!.value).toBe("draft");
      expect(button("Undo")).toBeUndefined();

      await roll();
      await act(async () => input("typed"));
      await reply(2, "late");
      expect(boxRef.current!.value).toBe("typed");
      await roll();
      await act(async () => input("changed"));
      await act(async () => input("typed"));
      await reject(3);
      expect(boxRef.current!.value).toBe("typed");

      await roll();
      await render(model);
      await reply(4, "other model");
      expect(boxRef.current!.value).toBe("typed");
      await roll();
      await render(model, true);
      await reject(5);
      expect(boxRef.current!.value).toBe("typed");
      await render(model);
      expect(host.textContent).not.toContain(failure.message);
      expect(button("Undo")).toBeUndefined();

      await roll();
      await reject(6);
      expect(boxRef.current!.value).not.toBe("typed");
      expect(host.querySelector("[role=alert]")?.textContent).toContain("an example of the program was put in");
      await act(async () => button("Undo")!.click());
      expect(boxRef.current!.value).toBe("typed");

      await roll();
      await act(async () => root.unmount());
      mounted = false;
      await reject(7);
      expect(usePromptUi.getState()).toMatchObject({ undo: null, diceError: null, diceBundled: false, editRefused: false });
      expect(edit).toHaveBeenCalledTimes(4);
    } finally {
      if (mounted) await act(async () => root.unmount());
      host.remove();
      document.execCommand = original;
      ask.mockRestore();
      ui.dropUndo();
      ui.setDiceError(null);
      ui.setEditRefused(false);
    }
  });
});

describe("the wildcard names of the prompt field", () => {
  const mount = async () => {
    const seen: WildcardNames[] = [];
    const Probe = () => { seen.push(useWildcardNames()); return null; };
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(createElement(Probe)));
    return { last: () => seen[seen.length - 1], stop: () => act(() => root.unmount()) };
  };

  it("reads the names, and reads them again when the studio says they changed", async () => {
    let names = ["colors"];
    service(() => json({ wildcards: names.map((name) => ({ name, count: 1 })), total: names.length }));
    const probe = await mount();
    expect(probe.last().names).toEqual(["colors"]);
    names = ["colors", "coffee"];
    await act(async () => { window.dispatchEvent(new CustomEvent(WILDCARDS_CHANGED, { detail: { changed: "wildcards" } })); });
    expect(probe.last().names).toEqual(["colors", "coffee"]);
    expect(probe.last().failure).toBeNull();
    await probe.stop();
  });

  it("keeps the failure with its words and does not pretend there are no wildcards", async () => {
    service(() => json({ error: "service_down", detail: "no" }, 503));
    const probe = await mount();
    expect(probe.last().failure).toBe("no");
    await probe.stop();
  });
});
