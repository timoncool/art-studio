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

const rows = () => [...host.querySelectorAll<HTMLButtonElement>("li button")];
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
