import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PipelineIndex from "../src/components/scenarios/PipelineIndex";
import type { Pipeline } from "../src/components/scenarios/pipelineClient";
import { WINDOW_ID } from "../src/lib/api";
import en from "../src/locales/en.json";

const text = en.scenarios;

function pipeline(id: string, name: string, ...labels: string[]): Pipeline {
  return {
    id, name, revision: 1,
    steps: labels.map((label) => ({ id: label.toLowerCase(), label, kind: "recipe", recipe: { model: "test-model" } })),
    pins: [],
  };
}

const first = pipeline("first", "First scenario", "Draft");
const second = pipeline("second", "Second scenario", "Finish", "Share");
const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

let host: HTMLDivElement;
let root: Root | undefined;
let request: ReturnType<typeof vi.fn<(url: string, init: RequestInit) => Promise<Response>>>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  vi.stubGlobal("fetch", request);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host.remove();
  vi.unstubAllGlobals();
});

async function mount() {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { translation: en } }, lng: "en" });
  await act(async () => root?.render(createElement(I18nextProvider, { i18n }, createElement(PipelineIndex))));
}

function button(name: string) {
  const found = [...host.querySelectorAll("button")].find((element) => element.textContent?.trim() === name);
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

const paths = () => request.mock.calls.map(([url]) => new URL(url, "http://studio.test").pathname);
const steps = () => [...host.querySelectorAll("ol li")].map((element) => element.textContent);
const status = () => host.querySelector('[role="status"]')?.textContent;
const alert = () => host.querySelector('[role="alert"]')?.textContent;
const heading = () => host.querySelector("h1")?.textContent;

function keyboardClick(target: HTMLButtonElement) {
  target.focus();
  expect(document.activeElement).toBe(target);
  // A native button's Enter/Space activation produces a click with no pointer click count.
  return act(async () => target.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })));
}

describe("Scenarios index with the Pipeline HTTP client", () => {
  it("lists definitions, fetches the selected details in server order, and restores row focus", async () => {
    request.mockResolvedValueOnce(answer({ pipelines: [first, second] }))
      .mockResolvedValueOnce(answer(pipeline("second", second.name, "Share", "Finish")));
    await mount();
    expect(heading()).toBe(en.rail.scenarios);
    expect(host.querySelectorAll("ul li")).toHaveLength(2);
    const target = button(second.name);
    expect(target.tabIndex).toBe(0);
    await keyboardClick(target);
    expect(paths()).toEqual(["/pipelines", "/pipelines/second"]);
    for (const [, init] of request.mock.calls) {
      expect(init.method).toBe("GET");
      expect(new Headers(init.headers).get("x-art-window")).toBe(WINDOW_ID);
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
    const back = button(text.back);
    expect(document.activeElement).toBe(back);
    expect(heading()).toBe(second.name);
    expect(steps()).toEqual(["Share", "Finish"]);

    await keyboardClick(back);
    expect(heading()).toBe(en.rail.scenarios);
    expect(document.activeElement).toBe(button(second.name));
    expect(paths()).toEqual(["/pipelines", "/pipelines/second"]);
  });

  it("distinguishes loading, refused, and empty lists and retries the same GET", async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    request.mockReturnValueOnce(pending).mockResolvedValueOnce(answer({ pipelines: [] }));
    await mount();
    expect(status()).toBe(text.listLoading);
    await act(async () => finish(answer({ error: "pipelines_busy", detail: "Server detail" }, 503)));
    expect(alert()).toBe(text.listFailed);
    expect(host.textContent).not.toContain(text.empty);

    await keyboardClick(button(text.retry));
    expect(paths()).toEqual(["/pipelines", "/pipelines"]);
    expect(alert()).toBeUndefined();
    expect(host.textContent).toContain(text.empty);
  });

  it("keeps the selected detail when it fails and retries that exact definition", async () => {
    request.mockResolvedValueOnce(answer({ pipelines: [first, second] }))
      .mockResolvedValueOnce(answer({ error: "pipeline_missing" }, 404))
      .mockResolvedValueOnce(answer(pipeline("first", first.name)));
    await mount();
    await keyboardClick(button(first.name));
    expect(alert()).toBe(text.detailFailed);
    expect(heading()).toBe(first.name);
    await keyboardClick(button(text.retry));
    expect(paths()).toEqual(["/pipelines", "/pipelines/first", "/pipelines/first"]);
    expect(alert()).toBeUndefined();
    expect(host.textContent).toContain(text.noSteps);
  });

  it("aborts the abandoned detail and ignores its late reply after selecting a new scenario", async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    request.mockResolvedValueOnce(answer({ pipelines: [first, second] }))
      .mockReturnValueOnce(pending).mockResolvedValueOnce(answer(second));
    await mount();
    await keyboardClick(button(first.name));
    expect(status()).toBe(text.detailLoading);
    const firstSignal = request.mock.calls[1][1].signal!;
    await keyboardClick(button(text.back));
    expect(firstSignal.aborted).toBe(true);
    expect(document.activeElement).toBe(button(first.name));
    await keyboardClick(button(second.name));
    await act(async () => finish(answer(first)));
    expect(paths()).toEqual(["/pipelines", "/pipelines/first", "/pipelines/second"]);
    expect(heading()).toBe(second.name);
    expect(steps()).toEqual(["Finish", "Share"]);
  });

  it("aborts a pending list when the screen unmounts", async () => {
    request.mockReturnValueOnce(new Promise(() => {}));
    await mount();
    const signal = request.mock.calls[0][1].signal!;
    act(() => root?.unmount());
    root = undefined;
    expect(signal.aborted).toBe(true);
  });
});
