import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProjects } from "../src/components/projects/projectStore";
import PipelineIndex from "../src/components/scenarios/PipelineIndex";
import type { Pipeline } from "../src/components/scenarios/pipelineClient";
import { WINDOW_ID } from "../src/lib/api";
import en from "../src/locales/en.json";

const text = en.scenarios;
const project = (id: string) => ({ id, name: id, revision: 1, pinned: false, boards: [] });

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
  useProjects.setState({ current: null });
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

  it("keeps the keyboard path through pending, failed, and successful detail retries", async () => {
    let fail!: (response: Response) => void;
    const pendingFailure = new Promise<Response>((resolve) => { fail = resolve; });
    request.mockResolvedValueOnce(answer({ pipelines: [first, second] }))
      .mockResolvedValueOnce(answer({ error: "pipeline_missing" }, 404))
      .mockReturnValueOnce(pendingFailure)
      .mockResolvedValueOnce(answer(pipeline("first", first.name)));
    await mount();
    await keyboardClick(button(first.name));
    expect(alert()).toBe(text.detailFailed);
    expect(heading()).toBe(first.name);
    const back = button(text.back);
    await keyboardClick(button(text.retry));
    expect(status()).toBe(text.detailLoading);
    expect(alert()).toBeUndefined();
    expect(host.textContent).not.toContain(text.noSteps);
    expect(document.activeElement).toBe(back);

    await act(async () => fail(answer({ error: "pipeline_missing" }, 404)));
    expect(alert()).toBe(text.detailFailed);
    expect(document.activeElement).toBe(back);
    await keyboardClick(button(text.retry));
    expect(paths()).toEqual(["/pipelines", "/pipelines/first", "/pipelines/first", "/pipelines/first"]);
    expect(alert()).toBeUndefined();
    expect(heading()).toBe(first.name);
    expect(host.textContent).toContain(text.noSteps);
    expect(document.activeElement).toBe(back);
    await keyboardClick(back);
    expect(document.activeElement).toBe(button(first.name));
  });

  it("preserves focus elsewhere when detail retry is activated without focus", async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    request.mockResolvedValueOnce(answer({ pipelines: [first] }))
      .mockResolvedValueOnce(answer({ error: "pipeline_missing" }, 404))
      .mockReturnValueOnce(pending);
    await mount();
    await keyboardClick(button(first.name));
    const retry = button(text.retry);
    const title = host.querySelector("h1")!;
    retry.focus();
    title.focus();
    await act(async () => retry.click());
    expect(status()).toBe(text.detailLoading);
    expect(document.activeElement).toBe(title);

    await act(async () => finish(answer(pipeline("first", first.name))));
    expect(host.textContent).toContain(text.noSteps);
    expect(document.activeElement).toBe(title);
  });

  it("aborts the abandoned detail retry and ignores its late reply after selecting a new scenario", async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    request.mockResolvedValueOnce(answer({ pipelines: [first, second] }))
      .mockResolvedValueOnce(answer({ error: "pipeline_missing" }, 404))
      .mockReturnValueOnce(pending).mockResolvedValueOnce(answer(second));
    await mount();
    await keyboardClick(button(first.name));
    await keyboardClick(button(text.retry));
    expect(status()).toBe(text.detailLoading);
    const retrySignal = request.mock.calls[2][1].signal!;
    await keyboardClick(button(text.back));
    expect(retrySignal.aborted).toBe(true);
    expect(document.activeElement).toBe(button(first.name));
    await keyboardClick(button(second.name));
    const rename = button(text.rename);
    rename.focus();
    await act(async () => finish(answer(first)));
    expect(paths()).toEqual(["/pipelines", "/pipelines/first", "/pipelines/first", "/pipelines/second"]);
    expect(heading()).toBe(second.name);
    expect(steps()).toEqual(["Finish", "Share"]);
    expect(document.activeElement).toBe(rename);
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

function form() {
  return host.querySelector<HTMLFormElement>("form")!;
}

function nameField() {
  return host.querySelector<HTMLInputElement>("form input")!;
}

function typeName(name: string) {
  act(() => {
    const input = nameField();
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const submit = () => form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

describe("creating a scenario draft", () => {
  it("validates trimmed UTF-8 names and returns focus when the form is cancelled by Escape", async () => {
    request.mockResolvedValueOnce(answer({ pipelines: [first] }));
    await mount();
    await keyboardClick(button(text.newDraft));
    expect(document.activeElement).toBe(nameField());
    expect(nameField().labels?.[0].textContent).toBe(text.draftName);
    expect(nameField().required).toBe(true);
    act(() => form().requestSubmit());
    typeName("   ");
    act(() => form().requestSubmit());
    expect(nameField().hasAttribute("aria-invalid")).toBe(false);
    typeName("📷".repeat(51));
    expect(nameField().getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(nameField().getAttribute("aria-describedby")!)?.textContent).toBe(text.draftNameInvalid);
    act(() => form().requestSubmit());
    expect(paths()).toEqual(["/pipelines"]);

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => nameField().dispatchEvent(escape));
    expect(escape.defaultPrevented).toBe(true);
    expect(form()).toBeNull();
    expect(document.activeElement).toBe(button(text.newDraft));
    expect(button(first.name)).toBeDefined();
  });

  it("posts the empty draft once and opens the returned revision without rereading it", async () => {
    let finish!: (response: Response) => void;
    const waiting = new Promise<Response>((resolve) => { finish = resolve; });
    request.mockResolvedValueOnce(answer({ pipelines: [] })).mockReturnValueOnce(waiting);
    await mount();
    await keyboardClick(button(text.newDraft));
    const name = "📷".repeat(50);
    typeName(`  ${name}  `);
    const create = button(text.draftCreate);
    act(() => {
      create.click();
      submit();
    });
    expect(paths()).toEqual(["/pipelines", "/pipelines"]);
    const [, init] = request.mock.calls[1];
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    expect(headers.get("x-art-window")).toBe(WINDOW_ID);
    expect(headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual({ name, steps: [], pins: [] });
    expect(nameField().value).toBe(`  ${name}  `);
    expect(nameField().readOnly).toBe(true);
    expect(button(text.draftCreating).getAttribute("aria-disabled")).toBe("true");
    expect(status()).toBe(text.draftCreating);

    await act(async () => finish(answer(pipeline("new-draft", name), 201)));
    expect(heading()).toBe(name);
    expect(host.textContent).toContain(text.noSteps);
    expect(document.activeElement).toBe(button(text.back));
    await keyboardClick(button(text.back));
    expect(document.activeElement).toBe(button(name));
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("retains the typed name and previous list when the server rejects the draft, then submits the corrected name explicitly", async () => {
    const name = "New draft";
    request.mockResolvedValueOnce(answer({ pipelines: [first] }))
      .mockResolvedValueOnce(answer({ error: "pipeline_invalid", detail: "Invalid pipeline definition: name" }, 400))
      .mockResolvedValueOnce(answer(pipeline("new-draft", "Corrected draft"), 201));
    await mount();
    await keyboardClick(button(text.newDraft));
    typeName(name);
    await keyboardClick(button(text.draftCreate));
    expect(alert()).toBe(text.draftRejected);
    expect(nameField().value).toBe(name);
    expect(document.activeElement).toBe(nameField());
    expect(nameField().getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(nameField().getAttribute("aria-describedby")!)?.textContent).toBe(text.draftRejected);
    expect(button(first.name)).toBeDefined();

    typeName("Corrected draft");
    expect(alert()).toBeUndefined();
    expect(nameField().hasAttribute("aria-invalid")).toBe(false);
    expect(nameField().hasAttribute("aria-describedby")).toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
    await keyboardClick(button(text.draftCreate));
    expect(request.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "POST", "POST"]);
    expect(JSON.parse(String(request.mock.calls[2][1].body))).toEqual({ name: "Corrected draft", steps: [], pins: [] });
    expect(heading()).toBe("Corrected draft");
  });

  it("refreshes after a lost POST response without sending an accidental second POST", async () => {
    const recovered = pipeline("recovered", "Unconfirmed draft");
    request.mockResolvedValueOnce(answer({ pipelines: [first] }))
      .mockRejectedValueOnce(new TypeError("network disconnected"))
      .mockResolvedValueOnce(answer({ error: "pipeline_failed" }, 500))
      .mockResolvedValueOnce(answer({ pipelines: [first, recovered] }))
      .mockResolvedValueOnce(answer(recovered));
    await mount();
    await keyboardClick(button(text.newDraft));
    typeName(recovered.name);
    await keyboardClick(button(text.draftCreate));
    expect(alert()).toBe(text.draftUnconfirmed);
    expect(nameField().value).toBe(recovered.name);
    act(() => { submit(); });
    expect(request).toHaveBeenCalledTimes(2);
    await keyboardClick(button(text.draftRefresh));
    expect(alert()).toBe(text.draftRefreshFailed);
    expect(button(first.name)).toBeDefined();
    await keyboardClick(button(text.draftRefresh));
    expect(alert()).toBeUndefined();
    expect(status()).toBe(text.draftReview);
    expect(nameField().value).toBe(recovered.name);
    await keyboardClick(button(recovered.name));
    expect(request.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "POST", "GET", "GET", "GET"]);
    expect(paths()[4]).toBe("/pipelines/recovered");
    expect(heading()).toBe(recovered.name);
  });

  it("recovers a closed draft in the current project and clears it on project switch", async () => {
    useProjects.setState({ current: project("A") });
    request.mockResolvedValueOnce(answer({ pipelines: [first] }));
    await mount();
    await keyboardClick(button(text.newDraft));
    typeName("Unfinished name");
    await keyboardClick(button(en.common.cancel));
    expect(document.activeElement).toBe(button(text.newDraft));

    await keyboardClick(button(text.newDraft));
    expect(nameField().value).toBe("Unfinished name");
    expect(document.activeElement).toBe(nameField());

    act(() => useProjects.setState({ current: project("B") }));
    expect(form()).toBeNull();
    expect(document.activeElement).toBe(button(text.newDraft));
    await keyboardClick(button(text.newDraft));
    expect(nameField().value).toBe("");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("ignores a late create reply in a new project while its own draft is open", async () => {
    useProjects.setState({ current: project("A") });
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    request.mockResolvedValueOnce(answer({ pipelines: [first] })).mockReturnValueOnce(pending);
    await mount();
    await keyboardClick(button(text.newDraft));
    typeName("Project A name");
    await keyboardClick(button(text.draftCreate));
    const firstSignal = request.mock.calls[1][1].signal!;

    act(() => useProjects.setState({ current: project("B") }));
    expect(firstSignal.aborted).toBe(true);
    await keyboardClick(button(text.newDraft));
    typeName("Project B name");
    await act(async () => finish(answer(pipeline("late", "Project A name"), 201)));

    expect(heading()).toBe(en.rail.scenarios);
    expect(nameField().value).toBe("Project B name");
    expect(document.activeElement).toBe(nameField());
    expect(host.textContent).not.toContain("Project A name");
    expect(request.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "POST"]);
  });

  it("aborts a pending draft POST when leaving the screen", async () => {
    let finish!: (response: Response) => void;
    const waiting = new Promise<Response>((resolve) => { finish = resolve; });
    request.mockResolvedValueOnce(answer({ pipelines: [] })).mockReturnValueOnce(waiting);
    await mount();
    await keyboardClick(button(text.newDraft));
    typeName("Pending draft");
    await keyboardClick(button(text.draftCreate));
    const signal = request.mock.calls[1][1].signal!;
    act(() => root?.unmount());
    root = undefined;
    expect(signal.aborted).toBe(true);
    await act(async () => finish(answer(pipeline("late", "Pending draft"), 201)));
    expect(host.textContent).toBe("");
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe("renaming a saved scenario", () => {
  async function openRename() {
    await keyboardClick(button(first.name));
    await keyboardClick(button(text.rename));
  }

  it("prefills the name and saves the original step and pin JSON once under the current revision", async () => {
    const rawSteps = String.raw`[ { "id":"draft", "label":"Draft", "kind":"recipe", "recipe":{"seed":18446744073709551615,"raw":{"label":"Nested ] and \"quote\"", "pins":[1,2]}} } ]`;
    const rawPins = String.raw`[ {"id":"seed","label":"Seed, [1]","step":"draft","field":"seed"} ]`;
    const definition = (name: string, revision: number) => new Response(
      `{"pins":${rawPins},"id":"first","name":${JSON.stringify(name)},"revision":${revision},"steps":${rawSteps}}`,
    );
    let finish!: (response: Response) => void;
    const waiting = new Promise<Response>((resolve) => { finish = resolve; });
    request.mockResolvedValueOnce(answer({ pipelines: [first, second] }))
      .mockResolvedValueOnce(definition(first.name, 1)).mockReturnValueOnce(waiting);
    await mount();
    await openRename();
    expect(nameField().value).toBe(first.name);
    expect(document.activeElement).toBe(nameField());

    const name = 'Draft "preview"';
    typeName(`  ${name}  `);
    act(() => {
      form().requestSubmit();
      submit();
    });
    expect(request).toHaveBeenCalledTimes(3);
    expect(paths()[2]).toBe("/pipelines/first");
    const [, init] = request.mock.calls[2];
    expect(init.method).toBe("PUT");
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(new Headers(init.headers).get("x-art-window")).toBe(WINDOW_ID);
    expect(init.body).toBe(`{"revision":1,"name":${JSON.stringify(name)},"steps":${rawSteps},"pins":${rawPins}}`);
    expect(nameField().readOnly).toBe(true);

    await act(async () => finish(definition(name, 2)));
    expect(heading()).toBe(name);
    expect(steps()).toEqual(["Draft"]);
    expect(form()).toBeNull();
    expect(document.activeElement).toBe(button(text.rename));
    await keyboardClick(button(text.back));
    expect(document.activeElement).toBe(button(name));
  });

  it.each(["save", "conflict refresh"])("keeps registry order and row focus after %s", async (operation) => {
    const selected = { ...first, id: "selected" };
    const bmp = pipeline("bmp", "\uFF21");
    const emoji = pipeline("emoji", "📷");
    const updated = { ...selected, name: emoji.name, revision: 2 };
    request.mockResolvedValueOnce(answer({ pipelines: [selected, bmp, emoji] }))
      .mockResolvedValueOnce(answer(selected));
    if (operation === "conflict refresh") {
      request.mockResolvedValueOnce(answer({ error: "pipeline_conflict", revision: 2 }, 409));
    }
    request.mockResolvedValueOnce(answer(updated));

    await mount();
    await openRename();
    typeName(operation === "save" ? updated.name : "My proposed name");
    await keyboardClick(button(text.renameSave));
    if (operation === "conflict refresh") {
      await keyboardClick(button(text.renameRefresh));
      expect(nameField().value).toBe("My proposed name");
      expect(document.activeElement).toBe(nameField());
    }

    await keyboardClick(button(text.back));
    const rows = [...host.querySelectorAll("ul li button")];
    expect(rows.map((row) => row.textContent)).toEqual([bmp.name, emoji.name, updated.name]);
    expect(document.activeElement).toBe(rows[2]);
    expect(request.mock.calls.map(([, init]) => init.method))
      .toEqual(operation === "save" ? ["GET", "GET", "PUT"] : ["GET", "GET", "PUT", "GET"]);
  });

  it("refreshes a conflict and sends fresh steps and pins on an explicit retry", async () => {
    const fresh = {
      ...first, name: "Updated elsewhere", revision: 5,
      steps: [...first.steps, ...pipeline("a", "Unused", "Upscale").steps],
      pins: [{ id: "scale", label: "Scale", step: "upscale", field: "value" }],
    };
    const name = "My new name";
    request.mockResolvedValueOnce(answer({ pipelines: [first] }))
      .mockResolvedValueOnce(answer(first))
      .mockResolvedValueOnce(answer({ error: "pipeline_conflict", revision: 5 }, 409))
      .mockResolvedValueOnce(answer(first))
      .mockResolvedValueOnce(answer(fresh))
      .mockResolvedValueOnce(answer({ ...fresh, name, revision: 6 }));
    await mount();
    await openRename();
    typeName(name);
    await keyboardClick(button(text.renameSave));
    expect(alert()).toBe(text.renameConflict);
    expect(nameField().value).toBe(name);
    expect(steps()).toEqual(["Draft"]);
    act(() => { submit(); });
    expect(request).toHaveBeenCalledTimes(3);
    await keyboardClick(button(text.renameRefresh));
    expect(alert()).toBe(text.renameRefreshFailed);
    act(() => { submit(); });
    expect(request).toHaveBeenCalledTimes(4);
    await keyboardClick(button(text.renameRefresh));
    expect(status()).toBe(text.renameRefreshed);
    expect(nameField().value).toBe(name);
    expect(heading()).toBe(fresh.name);
    expect(steps()).toEqual(["Draft", "Upscale"]);
    expect(request).toHaveBeenCalledTimes(5);
    expect(request.mock.calls[4][1].cache).toBe("no-store");

    await keyboardClick(button(text.renameSave));
    expect(request.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "GET", "PUT", "GET", "GET", "PUT"]);
    expect(JSON.parse(String(request.mock.calls[5][1].body))).toEqual({ name, revision: 5, steps: fresh.steps, pins: fresh.pins });
    expect(heading()).toBe(name);
    expect(steps()).toEqual(["Draft", "Upscale"]);
  });

  it("keeps the loaded definition after a failed update and cancels back to the rename control", async () => {
    request.mockResolvedValueOnce(answer({ pipelines: [first] })).mockResolvedValueOnce(answer(first))
      .mockResolvedValueOnce(answer({ error: "pipeline_failed" }, 500));
    await mount();
    await openRename();
    typeName("   ");
    act(() => form().requestSubmit());
    expect(request).toHaveBeenCalledTimes(2);
    typeName("📷".repeat(51));
    expect(nameField().getAttribute("aria-invalid")).toBe("true");
    act(() => form().requestSubmit());
    expect(request).toHaveBeenCalledTimes(2);
    typeName("Proposed");
    await keyboardClick(button(text.renameSave));
    expect(alert()).toBe(text.renameFailed);
    expect(heading()).toBe(first.name);
    expect(nameField().value).toBe("Proposed");

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => nameField().dispatchEvent(escape));
    expect(escape.defaultPrevented).toBe(true);
    expect(form()).toBeNull();
    expect(document.activeElement).toBe(button(text.rename));
    await keyboardClick(button(text.rename));
    expect(nameField().value).toBe(first.name);
    await keyboardClick(button(en.common.cancel));
    expect(document.activeElement).toBe(button(text.rename));
  });

  it("aborts an update on Back and leaves a different scenario alone when an old response arrives", async () => {
    let finish!: (response: Response) => void;
    const waiting = new Promise<Response>((resolve) => { finish = resolve; });
    request.mockResolvedValueOnce(answer({ pipelines: [first, second] }))
      .mockResolvedValueOnce(answer(first)).mockReturnValueOnce(waiting).mockResolvedValueOnce(answer(second));
    await mount();
    await openRename();
    typeName("Old rename");
    await keyboardClick(button(text.renameSave));
    const signal = request.mock.calls[2][1].signal!;
    await keyboardClick(button(text.back));
    expect(signal.aborted).toBe(true);
    expect(document.activeElement).toBe(button(first.name));
    await keyboardClick(button(second.name));
    await act(async () => finish(answer({ ...first, name: "Old rename", revision: 2 })));
    expect(heading()).toBe(second.name);
    expect(steps()).toEqual(["Finish", "Share"]);
    await keyboardClick(button(text.back));
    expect(document.activeElement).toBe(button(second.name));
    expect(button(first.name)).toBeDefined();
  });
});
