import { createElement, createRef, act, useState } from "react";
import { createInstance } from "i18next";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import { art, type Composed, type ModelCard, type PromptStyle } from "../src/lib/art";
import { useCreate } from "../src/components/create/createStore";
import EyePanel from "../src/components/create/prompt/EyePanel";
import PromptBlock from "../src/components/create/prompt/PromptBlock";
import { bundledSource, EmptyPromptError, pickExample, rollWithBundled, serviceSource } from "../src/components/create/prompt/dice";
import { currentProjectId, setCurrentProjectId } from "../src/components/projects/current";
import { usePromptUi } from "../src/components/create/prompt/promptUi";
import { useWildcardNames, type WildcardNames } from "../src/components/create/prompt/wildcardNames";
import { useStyle } from "../src/components/create/sections/style/store";
import { PROMPTS_CHANGED, WILDCARDS_CHANGED } from "../src/lib/mcpBridge";
import en from "../src/locales/en.json";
import ru from "../src/locales/ru.json";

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
    const composed: Composed = { seed: 3, prompt: "😀 ink", negative: "blur", style_ranges: { prompt: [[3, 6]], negative: [[0, 4]] } };
    service((url) => {
      if (url.endsWith("/prompts/compose")) return json(composed);
      if (url.includes("/prompts/random")) return json({ language: "ru", prompts: ["a"], syntax: [] });
      if (url.includes("/prompts/wildcards")) return json({ wildcards: [{ name: "colors", count: 3 }], total: 1 });
      return json({ total: 2, capped: false, variants: [] });
    });
    expect((await art.randomPrompts({ count: 4, lang: "ru" })).prompts).toEqual(["a"]);
    expect(asked[0].url).toMatch(/\/prompts\/random\?count=4&lang=ru$/);
    expect(await art.compose({ prompt: "{a|b}", seed: 3 })).toEqual(composed);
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

  it("accepts an older compose response without adding style ranges", async () => {
    const composed: Composed = { seed: 0, prompt: "ink", negative: null, template: null };
    service(() => json(composed));
    expect(await art.compose({ prompt: "ink" })).toStrictEqual(composed);
  });

  it.each([
    { label: "null style_ranges", style_ranges: null },
    { label: "missing negative array", style_ranges: { prompt: [] } },
    { label: "null prompt array", style_ranges: { prompt: null, negative: [] } },
    { label: "malformed pair", style_ranges: { prompt: [[0, 3, 4]], negative: [] } },
    { label: "fractional offset", style_ranges: { prompt: [[0, 1.5]], negative: [] } },
    { label: "negative offset", style_ranges: { prompt: [[-1, 2]], negative: [] } },
    { label: "empty span", style_ranges: { prompt: [[2, 2]], negative: [] } },
    { label: "reversed span", style_ranges: { prompt: [[2, 1]], negative: [] } },
    { label: "out-of-bounds span", style_ranges: { prompt: [[0, 7]], negative: [] } },
    { label: "range without negative text", style_ranges: { prompt: [], negative: [[0, 1]] } },
    { label: "end inside a surrogate pair", style_ranges: { prompt: [[0, 1]], negative: [] } },
    { label: "start inside a surrogate pair", style_ranges: { prompt: [[1, 2]], negative: [] } },
    { label: "negative boundary inside a surrogate pair", style_ranges: { prompt: [], negative: [[1, 2]] }, negative: "😀 blur" },
  ])("rejects a compose response with $label", async ({ style_ranges, negative = null }) => {
    service(() => json({ seed: 0, prompt: "😀 ink", negative, style_ranges }));
    await expect(art.compose({ prompt: "ink" })).rejects.toMatchObject({ name: "ArtError", code: "compose_response_invalid" });
  });
});

describe("the final prompt preview", () => {
  const ink: PromptStyle = {
    id: "ink", name: "Ink", prompt: "{prompt}, ink", negative: "{prompt}, blur",
    builtin: false, favorite: false, has_cover: false,
  };
  const legacy: Composed = { seed: 0, prompt: "ink, ink", negative: "blur, blur", template: "ink" };
  const ranged: Composed = { ...legacy, style_ranges: { prompt: [[5, 8]], negative: [[6, 10]] } };

  async function mountEye(language: "en" | "ru", draft = "ink") {
    const i18n = createInstance();
    await i18n.init({ lng: language, resources: { en: { translation: en }, ru: { translation: ru } } });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const anchor = createRef<HTMLButtonElement>();
    const { prompt } = useCreate.getState();
    const { chosen, list } = useStyle.getState();
    useCreate.setState({ prompt: draft });
    useStyle.setState({ chosen: [ink.id], list: [ink] });
    await act(async () => root.render(createElement(I18nextProvider, { i18n, children: createElement("div", null,
      createElement("button", { ref: anchor }),
      createElement(EyePanel, { anchor, model: undefined, onClose: () => {} }),
    ) })));
    return {
      dialog: document.querySelector("[role=dialog]")!,
      stop: async () => {
        await act(async () => root.unmount());
        host.remove();
        useCreate.setState({ prompt });
        useStyle.setState({ chosen, list });
      },
    };
  }

  function styleNotice(style: string, composition?: boolean) {
    window.dispatchEvent(new CustomEvent(PROMPTS_CHANGED, { detail: { changed: "styles", style, composition } }));
  }

  it("localizes a split surrogate error and recovers on retry", async () => {
    let answer: Composed = { seed: 0, prompt: "😀 ink", style_ranges: { prompt: [[0, 1]], negative: [] } };
    service(() => json(answer));
    const { dialog, stop } = await mountEye("ru", "😀 ink");
    try {
      const alert = dialog.querySelector("[role=alert]")!;
      expect(alert.textContent).toContain(`${ru.prompts.eye.invalidResponse} [compose_response_invalid]`);
      expect(dialog.querySelector(".pf-final")).toBeNull();
      const retry = alert.querySelector("button")!;
      expect(retry.textContent).toBe(ru.create.prompt.retry);
      expect(retry.tabIndex).toBe(0);
      retry.focus();
      expect(document.activeElement).toBe(retry);
      answer = { ...answer, style_ranges: { prompt: [[0, 2]], negative: [] } };
      await act(async () => retry.click());
      expect(asked).toHaveLength(2);
      expect(dialog.querySelector("[role=alert]")).toBeNull();
      expect(dialog.querySelector(".pf-final")?.textContent).toBe("😀 ink");
      expect(dialog.querySelector("mark")?.textContent).toBe("😀");
    } finally {
      await stop();
    }
  });

  it("retains both highlights after the selected style is renamed", async () => {
    let answer = ranged;
    service(() => json(answer));
    const { dialog, stop } = await mountEye("en");
    const highlights = () => [...dialog.querySelectorAll(".pf-final")].map((part) => [
      part.firstChild?.nodeValue, part.querySelector("mark")?.textContent,
    ]);
    try {
      expect(highlights()).toEqual([["ink, ", "ink"], ["blur, ", "blur"]]);
      answer = legacy;
      await act(async () => styleNotice(ink.id, false));
      expect(asked).toHaveLength(2);
      expect(highlights()).toEqual([["ink, ", "ink"], ["blur, ", "blur"]]);
      await act(async () => useStyle.setState({ list: [{ ...ink, name: "Renamed" }] }));
      expect(asked).toHaveLength(2);
      expect(highlights()).toEqual([["ink, ", "ink"], ["blur, ", "blur"]]);
    } finally {
      await stop();
    }
  });

  it("does not reuse the suffix ranges after the template becomes a prefix with the same final text", async () => {
    let answer = ranged;
    service(() => json(answer));
    const { dialog, stop } = await mountEye("en");
    try {
      expect(dialog.querySelector(".pf-final")?.firstChild?.nodeValue).toBe("ink, ");
      expect(dialog.querySelector(".pf-final mark")?.textContent).toBe("ink");
      answer = legacy;
      await act(async () => styleNotice(ink.id, true));
      expect(asked).toHaveLength(2);
      expect(dialog.querySelector(".pf-final")?.textContent).toBe(legacy.prompt);
      expect(dialog.querySelector("mark")).toBeNull();
      answer = { ...legacy, style_ranges: { prompt: [[0, 3]], negative: [[6, 10]] } };
      await act(async () => useStyle.setState({ list: [{ ...ink, prompt: "ink, {prompt}" }] }));
      expect(dialog.querySelector(".pf-final")?.firstChild).toBe(dialog.querySelector(".pf-final mark"));
      expect(dialog.querySelector(".pf-final mark")?.textContent).toBe("ink");
      answer = { ...legacy, style_ranges: { prompt: [], negative: [] } };
      await act(async () => styleNotice(ink.id, false));
      expect(dialog.querySelector(".pf-final")?.textContent).toBe(legacy.prompt);
      expect(dialog.querySelector("mark")).toBeNull();
    } finally {
      await stop();
    }
  });

  it("invalidates ranges on unknown changes, changed responses and changed input", async () => {
    let answer = ranged;
    service(() => json(answer));
    const { dialog, stop } = await mountEye("en");
    const refresh = async (next: Composed, style = "other") => {
      answer = next;
      const before = asked.length;
      await act(async () => styleNotice(style));
      expect(asked).toHaveLength(before + 1);
      expect(dialog.querySelector(".pf-final")?.textContent).toBe(next.prompt);
    };
    try {
      await refresh(legacy);
      expect(dialog.querySelectorAll("mark")).toHaveLength(2);
      for (const changed of [{ ...legacy, template: "other" }, { ...legacy, prompt: "ink, pen" }]) {
        await refresh(ranged);
        expect(dialog.querySelectorAll("mark")).toHaveLength(2);
        await refresh(changed);
        expect(dialog.querySelector("mark")).toBeNull();
      }

      await refresh(ranged);
      await refresh(legacy, ink.id);
      expect(dialog.querySelector("mark")).toBeNull();
      await refresh(ranged);
      answer = legacy;
      await act(async () => useCreate.setState({ prompt: "changed input" }));
      expect(JSON.parse(asked[asked.length - 1].init.body as string).prompt).toBe("changed input");
      expect(dialog.querySelector(".pf-final")?.textContent).toBe(legacy.prompt);
      expect(dialog.querySelector("mark")).toBeNull();
    } finally {
      await stop();
    }
  });
});

describe("the dice", () => {
  const bundled = bundledSource(["own example"], () => "");

  it("reads the editable examples file again on every roll", async () => {
    const path = "prompts/examples.txt";
    let line = "first";
    service(() => json({ path, prompts: [line] }));
    expect(await art.promptExamples()).toEqual({ path, prompts: ["first"] });
    line = "second";
    expect(await art.promptExamples()).toEqual({ path, prompts: ["second"] });
    expect(asked).toHaveLength(2);
    for (const request of asked) {
      expect(request.url).toMatch(/\/prompts\/examples$/);
      expect(request.init.cache).toBe("no-store");
    }
  });

  it("skips duplicates, the current prompt and the previous roll after undo", () => {
    expect(pickExample(["a", " a ", "b", "c", ""], " b ", "a", () => 0)).toBe("c");
    expect(pickExample(["a", " a ", "b"], "", null, () => 0.5)).toBe("b");
    expect(pickExample([" a "], "a", null)).toBeNull();
    expect(() => pickExample([" "], "", null)).toThrow(EmptyPromptError);
  });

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
    type Samples = Awaited<ReturnType<typeof art.promptExamples>>;
    const pending: { resolve: (samples: Samples) => void; reject: (error: Error) => void }[] = [];
    const failure = new Error("Dice service unavailable");
    const ask = vi.spyOn(art, "promptExamples").mockImplementation(() =>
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
      pending[request].resolve({ path: "prompts/examples.txt", prompts: [text] });
    });
    const reject = (request: number) => act(async () => {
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
      expect(ask).toHaveBeenCalledTimes(1);
      expect(button("A random ready prompt")!.getAttribute("aria-busy")).toBe("true");
      expect(button("A random ready prompt")!.getAttribute("aria-description")).toContain("prompts/examples.txt");
      await reply(0, "newer");
      expect(boxRef.current!.value).toBe("newer");
      const undo = usePromptUi.getState().undo;
      expect(undo).toMatchObject({ text: "draft" });
      expect(edit).toHaveBeenCalledTimes(1);
      await act(async () => button("Undo")!.click());
      expect(boxRef.current!.value).toBe("draft");
      expect(button("Undo")?.disabled).toBe(true);

      const project = currentProjectId();
      await roll();
      setCurrentProjectId(project === "other" ? null : "other");
      setCurrentProjectId(project);
      await reply(1, "other project's selection");
      expect(boxRef.current!.value).toBe("draft");
      expect(edit).toHaveBeenCalledTimes(2);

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
      expect(button("Undo")?.disabled).toBe(true);

      await roll();
      await reject(6);
      expect(boxRef.current!.value).not.toBe("typed");
      expect(host.querySelector("[role=alert]")?.textContent).toContain("an example of the program was put in");
      await act(async () => button("Undo")!.click());
      expect(boxRef.current!.value).toBe("typed");

      await render({ ...model, family: "ideogram4-6" });
      const source = JSON.stringify({
        high_level_description: "old",
        compositional_deconstruction: { background: "bg", elements: [{ type: "object", desc: "red", bbox: [1, 1, 100, 100] }] },
        extra: "keep",
      });
      await act(async () => input(source));
      await roll();
      await reply(7, "new scene");
      expect(usePromptUi.getState().undo?.text).toBe(source);
      const scene = () => host.querySelector<HTMLTextAreaElement>(".pf-struct-scene")?.value;
      expect(scene()).toBe("new scene");
      await act(async () => button("Undo")!.click());
      expect(scene()).toBe("old");

      await roll();
      await act(async () => root.unmount());
      mounted = false;
      await reject(8);
      expect(ask).toHaveBeenCalledTimes(9);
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
