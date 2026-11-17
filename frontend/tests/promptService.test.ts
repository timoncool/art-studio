import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { art } from "../src/lib/art";
import { bundledSource, rollWithBundled, serviceSource } from "../src/components/create/prompt/dice";
import { useWildcardNames, type WildcardNames } from "../src/components/create/prompt/wildcardNames";
import { WILDCARDS_CHANGED } from "../src/lib/mcpBridge";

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
    await art.composePrompt({ prompt: "{a|b}", seed: 3 });
    expect(asked[1].url).toMatch(/\/prompts\/compose$/);
    expect(asked[1].init.method).toBe("POST");
    expect(JSON.parse(asked[1].init.body as string)).toEqual({ prompt: "{a|b}", seed: 3 });
    await art.promptVariants({ prompt: "{a|b}", first: 5 });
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
