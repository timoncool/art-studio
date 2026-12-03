import { createInstance } from "i18next";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULTS } from "../src/components/create/search/worksQuery";
import LibraryPromptGroups from "../src/components/library/LibraryPromptGroups";
import { libraryQuery } from "../src/components/library/librarySearch";
import { serializePromptGroupsQuery, type PromptGroup } from "../src/components/library/promptGroupsClient";
import { art, type WorksQuery } from "../src/lib/art";
import en from "../src/locales/en.json";
import ru from "../src/locales/ru.json";

let host: HTMLDivElement;
let root: Root;
const select = vi.fn<(prompt: string) => void>();
const fetchGroups = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetchGroups);
  select.mockReset();
  fetchGroups.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mounted(language = "en") {
  const i18n = createInstance();
  await i18n.init({ lng: language, resources: { en: { translation: en }, ru: { translation: ru } } });
  return (query: WorksQuery) => act(async () => root.render(createElement(StrictMode, null,
    createElement(I18nextProvider, { i18n }, createElement(LibraryPromptGroups, { query, onSelect: select })),
  )));
}

function page(prompts: PromptGroup[], next?: PromptGroup) {
  return Response.json({ prompts, next });
}

function deferred() {
  let resolve!: (result: Response) => void;
  const promise = new Promise<Response>((finish) => { resolve = finish; });
  return { promise, resolve };
}

const rows = () => [...host.querySelectorAll<HTMLButtonElement>("li > button:first-child")];
const prompts = () => rows().map((row) => row.querySelector("bdi")?.textContent);
const action = () => host.querySelector<HTMLButtonElement>(".lb-prompt-groups > button")!;
const at = (call: number) => {
  const [input, options] = fetchGroups.mock.calls[call];
  return { url: new URL(String(input), "http://unused.test"), init: options };
};
const click = (element: HTMLButtonElement) => act(async () => element.click());

describe("Library exact prompt groups", () => {
  it("keeps the work filters, cursor and displayed prompt exact, and focuses the first added result", async () => {
    const leading = { prompt: " Cat +\n ", count: 1250 };
    const distinct = { prompt: " Cat +\n", count: 1024 };
    const lower = { prompt: " cat +\n ", count: 10 };
    fetchGroups.mockResolvedValueOnce(page([leading, distinct], distinct));
    fetchGroups.mockResolvedValueOnce(page([distinct, lower]));
    const render = await mounted("ru");
    const query: WorksQuery = {
      project: "p-1", q: "\"cat +\"|dog", syntax: "expression", before: 7, facets: true,
      limit: 2, seed: "18446744073709551615", sampler: "euler a", model: ["a", "b"], disliked: false, since: 100,
    };
    await render(query);
    expect(fetchGroups).toHaveBeenCalledTimes(1);
    expect(at(0).url.pathname).toBe("/works/prompts");
    expect(Object.fromEntries(at(0).url.searchParams)).toEqual({
      disliked: "0", limit: "2", model: "a,b", project: "p-1", q: "\"cat +\"|dog",
      sampler: "euler a", seed: "18446744073709551615", since: "100", syntax: "expression",
    });
    expect(at(0).init?.signal).toBeInstanceOf(AbortSignal);
    expect(prompts()).toEqual([leading.prompt, distinct.prompt]);
    expect(rows()[0].textContent).toContain(new Intl.NumberFormat("ru").format(1250));
    await click(rows()[0]);
    expect(select).toHaveBeenCalledExactlyOnceWith(leading.prompt);

    const { since, disliked, ...otherFilters } = query;
    await render({ since, disliked, ...otherFilters, before: 99 });
    expect(fetchGroups).toHaveBeenCalledTimes(1);
    action().focus();
    await click(action());
    expect(Object.fromEntries(at(1).url.searchParams)).toEqual({
      ...Object.fromEntries(at(0).url.searchParams), after_count: "1024", after_prompt: distinct.prompt,
    });
    expect(prompts()).toEqual([leading.prompt, distinct.prompt, lower.prompt]);
    expect(document.activeElement).toBe(rows()[2]);
    expect(host.querySelector(".lb-prompt-groups > button")).toBeNull();
  });

  it("aborts superseded work and ignores stale responses on a changed project", async () => {
    const stale = deferred();
    const current = deferred();
    fetchGroups.mockReturnValueOnce(stale.promise).mockReturnValueOnce(current.promise);
    const render = await mounted();
    await render({ project: "old" });
    expect(host.querySelector('[role="status"]')?.textContent).toBe(en.library.promptGroups.loading);
    await render({ project: "new" });
    expect(at(0).init?.signal?.aborted).toBe(true);
    expect(at(1).url.searchParams.get("project")).toBe("new");

    await act(async () => current.resolve(page([{ prompt: "new", count: 1 }])));
    await act(async () => stale.resolve(page([{ prompt: "old", count: 5 }])));
    expect(prompts()).toEqual(["new"]);
    const last = deferred();
    fetchGroups.mockReturnValueOnce(last.promise);
    await render({ project: "next" });
    await act(async () => root.render(null));
    expect(at(2).init?.signal?.aborted).toBe(true);
  });

  it("retries the first request and moves focus to an empty result after recovery", async () => {
    fetchGroups.mockResolvedValueOnce(new Response("", { status: 500 })).mockResolvedValueOnce(page([]));
    const render = await mounted();
    await render({ q: "none" });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(en.library.promptGroups.failed);
    action().focus();
    await click(action());
    expect(at(1).url.href).toBe(at(0).url.href);
    const status = host.querySelector('[role="status"]');
    expect(status?.textContent).toBe(en.library.promptGroups.empty);
    expect(document.activeElement).toBe(status);
    expect(rows()).toHaveLength(0);
    expect(select).not.toHaveBeenCalled();
  });

  it("does not turn an explicitly empty exact filter into an unfiltered request", async () => {
    const unset = libraryQuery(DEFAULTS, null);
    const empty = libraryQuery({ ...DEFAULTS, promptExact: "" }, null);
    if ("issue" in unset || "issue" in empty) throw new Error("Expected typed work filters");
    expect(new URLSearchParams(serializePromptGroupsQuery(unset)).get("prompt_exact")).toBeNull();
    expect(new URLSearchParams(serializePromptGroupsQuery(empty)).get("prompt_exact")).toBe("");

    fetchGroups.mockResolvedValueOnce(Response.json({ error: "bad_request" }, { status: 400 }));
    await expect(art.works(empty)).rejects.toMatchObject({ code: "bad_request" });
    expect(at(0).url.searchParams.get("prompt_exact")).toBe("");
  });

  it("retains loaded rows and the exact cursor when more fails, then restores keyboard focus on retry", async () => {
    const first = { prompt: "first ", count: 2 };
    const retry = deferred();
    fetchGroups.mockResolvedValueOnce(page([first], first))
      .mockRejectedValueOnce(new Error("disconnected")).mockReturnValueOnce(retry.promise);
    const render = await mounted();
    await render({ q: "fox" });
    const more = action();
    more.focus();
    await click(more);
    expect(document.activeElement).toBe(more);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(en.library.promptGroups.moreFailed);
    expect(prompts()).toEqual([first.prompt]);
    await click(more);
    expect(more.getAttribute("aria-disabled")).toBe("true");
    await click(more);
    expect(fetchGroups).toHaveBeenCalledTimes(3);
    expect(at(2).url.href).toBe(at(1).url.href);
    expect(at(2).url.searchParams.get("after_prompt")).toBe(first.prompt);

    await act(async () => retry.resolve(page([{ prompt: "last", count: 1 }])));
    expect(prompts()).toEqual([first.prompt, "last"]);
    expect(document.activeElement).toBe(rows()[1]);
  });
});

const similar = () => host.querySelector<HTMLElement>(".lb-similar-prompts")!;
const similarRows = () => [...similar().querySelectorAll<HTMLButtonElement>("li > button:first-child")];
const similarAction = (scope: HTMLElement, label: string) =>
  [...scope.querySelectorAll("button")].find((button) => button.textContent === label)!;
const slider = () => similar().querySelector<HTMLInputElement>('input[type="range"]')!;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const setThreshold = (value: number) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(), String(value));
  slider().dispatchEvent(new Event("input", { bubbles: true }));
});
const similarPage = (prompts: Array<PromptGroup & { score: number }>, next?: string) =>
  Response.json({ algorithm: "unicode-trigram-dice-v1", prompts, next });

async function press(target: HTMLElement, key: string, options?: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  await act(async () => target.dispatchEvent(event));
  return event;
}

describe("Library similar prompt groups", () => {
  it("keeps Back, the slider, results, and explicit Restart in native tab order", async () => {
    fetchGroups.mockResolvedValueOnce(page([{ prompt: "anchor", count: 1 }]))
      .mockResolvedValueOnce(similarPage([{ prompt: "match", count: 1, score: 9999 }], "expired"))
      .mockResolvedValueOnce(Response.json({ error: "prompt_groups_cursor_stale" }, { status: 409 }))
      .mockResolvedValueOnce(similarPage([{ prompt: "fresh match", count: 1, score: 9999 }]));
    const render = await mounted();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await render({});
    await click(similarAction(host, en.library.promptGroups.similarAction));
    await advance(250);
    await click(similarAction(similar(), en.create.search.showMore));

    const back = similarAction(similar(), en.library.promptGroups.similarBack);
    const threshold = slider();
    const result = similarRows()[0];
    const restart = similarAction(similar(), en.library.promptGroups.similarRestart);
    const controls = [...host.querySelectorAll<HTMLElement>("button, input")]
      .filter((control) => !control.closest("[hidden]"));
    expect(controls).toEqual([back, threshold, result, restart]);
    expect(controls.map((control) => control.tabIndex)).toEqual([0, 0, 0, 0]);
    for (const control of controls) {
      control.focus();
      expect(document.activeElement).toBe(control);
      expect((await press(control, "Tab")).defaultPrevented).toBe(false);
      expect((await press(control, "Tab", { shiftKey: true })).defaultPrevented).toBe(false);
    }
    expect(fetchGroups).toHaveBeenCalledTimes(3);
    await click(restart);
    expect(at(3).url.href).toBe(at(1).url.href);
    expect(document.activeElement).toBe(similarRows()[0]);
  });

  it("handles Escape inside the similar view and leaves outside and repeated Escape alone", async () => {
    fetchGroups.mockResolvedValueOnce(page([{ prompt: "anchor", count: 1 }]));
    const render = await mounted();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await render({});
    const trigger = similarAction(host, en.library.promptGroups.similarAction);
    await click(trigger);
    const dialog = document.createElement("dialog");
    const input = document.createElement("input");
    dialog.append(input);
    host.append(dialog);
    dialog.showModal();
    input.focus();
    const modalEscape = vi.fn((event: KeyboardEvent) => event.preventDefault());
    dialog.addEventListener("keydown", modalEscape);
    const outside = await press(input, "Escape");
    expect(modalEscape).toHaveBeenCalledExactlyOnceWith(outside);
    expect(similar()).not.toBeNull();
    expect(document.activeElement).toBe(input);
    dialog.close();

    const observer = vi.fn();
    document.body.addEventListener("keydown", observer);
    try {
      const threshold = slider();
      threshold.focus();
      expect((await press(threshold, "Escape")).defaultPrevented).toBe(true);
      expect(observer).not.toHaveBeenCalled();
      expect(similar()).toBeNull();
      expect(document.activeElement).toBe(trigger);
      const repeat = await press(trigger, "Escape", { repeat: true });
      expect(observer).toHaveBeenCalledExactlyOnceWith(repeat);
      expect(repeat.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(trigger);
      expect(fetchGroups).toHaveBeenCalledTimes(1);
    } finally {
      document.body.removeEventListener("keydown", observer);
    }
  });

  it("closes from a focused similar result on Escape and restores its original trigger", async () => {
    fetchGroups.mockResolvedValueOnce(page([{ prompt: "anchor", count: 1 }]))
      .mockResolvedValueOnce(similarPage([{ prompt: "match", count: 1, score: 9999 }]));
    const render = await mounted();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await render({});
    const trigger = similarAction(host, en.library.promptGroups.similarAction);
    await click(trigger);
    await advance(250);
    const result = similarRows()[0];
    result.focus();
    await act(async () => result.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(similar()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("returns focus to the prompts heading if Back replaces the originating results", async () => {
    const replacement = deferred();
    fetchGroups.mockResolvedValueOnce(page([{ prompt: "anchor", count: 1 }]))
      .mockReturnValueOnce(replacement.promise);
    const render = await mounted();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await render({ project: "old" });
    const trigger = similarAction(host, en.library.promptGroups.similarAction);
    await click(trigger);
    await render({ project: "new" });
    const heading = host.querySelector("h2[tabindex='-1']");
    await click(similarAction(similar(), en.library.promptGroups.similarBack));
    expect(trigger.isConnected).toBe(false);
    expect(document.activeElement).toBe(heading);
    expect(document.activeElement?.textContent).toBe(en.library.promptGroups.prompts);
    expect(prompts()).toEqual([]);
    await act(async () => replacement.resolve(page([{ prompt: "new result", count: 1 }])));
    expect(prompts()).toEqual(["new result"]);
    expect(document.activeElement).toBe(heading);
  });

  it("preserves focus moved outside the similar section before it closes", async () => {
    fetchGroups.mockResolvedValueOnce(page([{ prompt: "anchor", count: 1 }]));
    const render = await mounted();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await render({});
    await click(similarAction(host, en.library.promptGroups.similarAction));
    const external = document.createElement("button");
    host.append(external);
    external.focus();
    expect(document.activeElement).toBe(external);
    await click(similarAction(similar(), en.library.promptGroups.similarBack));
    expect(similar()).toBeNull();
    expect(document.activeElement).toBe(external);
  });

  it("opens a scoped secondary lookup, forwards the opaque cursor, and selects exact result text", async () => {
    const anchor = "    Red fox +\n ";
    const match = "    Blue fox +\n ";
    const last = "Red  fox +\n ";
    const cursor = "opaque +/?=";
    fetchGroups.mockResolvedValueOnce(page([{ prompt: anchor, count: 1 }]))
      .mockResolvedValueOnce(similarPage([{ prompt: match, count: 2, score: 9200 }], cursor))
      .mockResolvedValueOnce(similarPage([{ prompt: last, count: 1, score: 9100 }]));
    const render = await mounted();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await render({ q: '"red fox"|dog', syntax: "expression", project: "p1", before: 2, facets: true, prompt_exact: "used by exact only" });
    expect(at(0).url.searchParams.get("prompt_exact")).toBe("used by exact only");
    const secondary = similarAction(host, en.library.promptGroups.similarAction);
    expect(document.getElementById(secondary.getAttribute("aria-describedby")!)?.textContent).toBe(anchor);
    await click(secondary);
    expect(select).not.toHaveBeenCalled();
    expect(similar().querySelector("p bdi")?.textContent).toBe(anchor);
    const back = similarAction(similar(), en.library.promptGroups.similarBack);
    expect(document.activeElement).toBe(back);
    expect(slider().value).toBe("80");
    expect(slider().getAttribute("aria-valuetext")).toBe("80%");
    await advance(250);
    expect(at(1).url.pathname).toBe("/works/prompts/similar");
    const filters = { project: "p1", q: '"red fox"|dog', syntax: "expression", anchor, min_score: "8000" };
    expect(Object.fromEntries(at(1).url.searchParams)).toEqual(filters);
    await click(similarAction(similar(), en.create.search.showMore));
    expect(Object.fromEntries(at(2).url.searchParams)).toEqual({ ...filters, cursor });
    expect(similarRows().map((button) => button.querySelector("bdi")?.textContent)).toEqual([match, last]);
    await click(similarRows()[1]);
    expect(select).toHaveBeenCalledExactlyOnceWith(last);
    await click(back);
    expect(document.activeElement).toBe(secondary);
    expect(fetchGroups).toHaveBeenCalledTimes(3);
  });

  it("debounces the slider and drops stale results after both threshold and project changes", async () => {
    const staleThreshold = deferred();
    const staleProject = deferred();
    const anchor = "anchor ";
    fetchGroups.mockResolvedValueOnce(page([{ prompt: anchor, count: 1 }]))
      .mockReturnValueOnce(staleThreshold.promise)
      .mockReturnValueOnce(staleProject.promise)
      .mockResolvedValueOnce(similarPage([{ prompt: "actual result ", count: 1, score: 9600 }]));
    const render = await mounted();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await render({ project: "old" });
    await click(similarAction(host, en.library.promptGroups.similarAction));
    await advance(250);
    expect(fetchGroups).toHaveBeenCalledTimes(2);
    const threshold = slider();
    threshold.focus();
    await setThreshold(81);
    expect(document.activeElement).toBe(threshold);
    expect(at(1).init?.signal?.aborted).toBe(true);
    await advance(100);
    await setThreshold(94);
    expect(document.activeElement).toBe(threshold);
    await advance(249);
    expect(fetchGroups).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(document.activeElement).toBe(threshold);
    expect(at(2).url.searchParams.get("min_score")).toBe("9400");
    expect(at(2).url.searchParams.has("cursor")).toBe(false);

    await render({ project: "new" });
    expect(at(2).init?.signal?.aborted).toBe(true);
    await advance(250);
    expect(Object.fromEntries(at(3).url.searchParams)).toEqual({ project: "new", anchor, min_score: "9400" });
    await act(async () => staleThreshold.resolve(similarPage([{ prompt: "wrong threshold", count: 9, score: 8000 }])));
    await act(async () => staleProject.resolve(similarPage([{ prompt: "wrong project", count: 7, score: 9999 }])));
    expect(similarRows().map((button) => button.querySelector("bdi")?.textContent)).toEqual(["actual result "]);
  });

  it("aborts when leaving an anchor and shows the filter guidance for an overly broad scan", async () => {
    const stale = deferred();
    fetchGroups.mockResolvedValueOnce(page([{ prompt: "old anchor", count: 1 }, { prompt: "new anchor", count: 1 }]))
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(Response.json({ error: "prompt_groups_too_broad" }, { status: 422 }));
    const render = await mounted();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await render({});
    const actions = [...host.querySelectorAll<HTMLButtonElement>("li > button:nth-child(2)")];
    await click(actions[0]);
    await advance(250);
    await click(similarAction(similar(), en.library.promptGroups.similarBack));
    expect(at(1).init?.signal?.aborted).toBe(true);
    await click(actions[1]);
    await advance(250);
    expect(at(2).url.searchParams.get("anchor")).toBe("new anchor");
    await act(async () => stale.resolve(similarPage([{ prompt: "stale result", count: 1, score: 9999 }])));
    expect(similarRows()).toHaveLength(0);
    expect(similar().querySelector('[role="alert"]')?.textContent).toBe(en.library.promptGroups.similarTooBroad);
    expect(similarAction(similar(), en.create.search.retry)).toBeUndefined();
  });

  it("requires an explicit restart for an expired similarity cursor", async () => {
    const expired = deferred();
    fetchGroups.mockResolvedValueOnce(page([{ prompt: "anchor", count: 1 }]))
      .mockResolvedValueOnce(similarPage([{ prompt: "old page", count: 1, score: 9999 }], "expired"))
      .mockReturnValueOnce(expired.promise)
      .mockResolvedValueOnce(similarPage([]));
    const render = await mounted();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await render({ project: "p1" });
    await click(similarAction(host, en.library.promptGroups.similarAction));
    await advance(250);
    const more = similarAction(similar(), en.create.search.showMore);
    more.focus();
    await click(more);
    expect(document.activeElement).toBe(more);
    await act(async () => expired.resolve(Response.json({ error: "prompt_groups_cursor_stale" }, { status: 409 })));
    const restart = similarAction(similar(), en.library.promptGroups.similarRestart);
    expect(restart).toBe(more);
    expect(document.activeElement).toBe(restart);
    expect(at(2).url.searchParams.get("cursor")).toBe("expired");
    expect(similar().querySelector('[role="alert"]')?.textContent).toBe(en.library.promptGroups.similarStale);
    expect(similarRows()).toHaveLength(1);
    await advance(1000);
    expect(fetchGroups).toHaveBeenCalledTimes(3);
    await click(restart);
    expect(at(3).url.href).toBe(at(1).url.href);
    expect(similarRows()).toHaveLength(0);
    expect(similar().querySelector('[role="status"]')?.textContent).toBe(en.library.promptGroups.similarEmpty);
  });
});
