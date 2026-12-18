import { act } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { expect, it, vi } from "vitest";
import Actions from "../src/components/create/Actions";
import Composer from "../src/components/create/Composer";
import { useCreate } from "../src/components/create/createStore";
import { fromWorks, shownOf } from "../src/components/create/taskViews";
import { currentProjectId, setCurrentProjectId } from "../src/components/projects/current";
import type { ModelCard, WorkSummary } from "../src/lib/art";
import en from "../src/locales/en.json";

const model: ModelCard = {
  id: "generator", name: "Fixture model", engine: "mock", engine_name: "Mock", family: "fixture",
  place: "local", unavailable: null, components: [], params: [],
  caps: {
    create: true, refine: false, mask: "none", edit_by_words: false, references: 0,
    lora: false, negative_prompt: true, preview: false, cancel: true, upscale: true,
  },
  defaults: { width: 512, height: 512, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 2048 * 2048 },
};
const project = "source-project";
const source: WorkSummary = {
  id: "source-work", task: "source-task", width: 512, height: 384, created_at: 1, project,
  prompt: "Old prompt", operation: "create", model: model.id, seed: 1,
  parent: null, favorite: false, disliked: false,
};
const next = { ...source, id: "next-work", task: "next-task", project: "next-project" };

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const response = new Promise<Response>((done) => { resolve = done; });
  return { response, resolve };
}

it("native Upscale queues once and keeps the shown source on refusal", async () => {
  const previous = useCreate.getState();
  const previousProject = currentProjectId();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const accepted = deferredResponse();
  const refused = deferredResponse();
  const late = deferredResponse();
  const replies = [accepted, refused, late];
  const orders: unknown[] = [];
  const streams: string[] = [];
  const close = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", class {
    constructor(url: string) { streams.push(new URL(url, location.href).pathname); }
    close() { close(); }
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url, location.href).pathname;
    if (path === "/works/source-work") return Response.json(source);
    if (path === "/works/next-work") return Response.json(next);
    if (path === "/tasks" && init.method === "POST") {
      const order = JSON.parse(String(init.body));
      orders.push(order);
      if (order.kind === "image_upscale") {
        const reply = replies.shift();
        if (!reply) throw new Error("Unexpected extra Upscale order");
        return reply.response;
      }
      return Response.json({
        id: "create-task", recipe: order, units: [{ index: 0, job_id: "create-job", seed: 17 }],
      });
    }
    throw new Error(`Unexpected service request: ${init.method ?? "GET"} ${path}`);
  });

  const dialog = () => host.querySelector<HTMLFormElement>('form[role="dialog"]');
  const button = (label: string, container: ParentNode = host) =>
    Array.from(container.querySelectorAll("button")).find((control) => control.textContent === label || control.getAttribute("aria-label") === label)!;
  const open = () => act(async () => button(en.create.upscale).click());
  const submit = () => dialog()!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  const scale = () => dialog()!.querySelectorAll("select")[1];
  const i18n = createInstance();
  const renderCreate = () => root.render(
    <I18nextProvider i18n={i18n}>
      <Actions task={initialTasks[0]} unit={initialTasks[0].units[0]} />
      <Composer model={model} task={initialTasks[0]} busy={false} busyPct={null} />
    </I18nextProvider>,
  );
  const draft = { prompt: "Lighthouse at dawn", seed: "17", exactSize: { width: 512, height: 512 } };
  const initialTasks = fromWorks([source, next]);
  const sent = {
    kind: "image_upscale", source_work: source.id, mode: "fast", scale: { kind: "factor", factor: 4 },
    project, first: true,
  };

  try {
    await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t" });
    setCurrentProjectId(project);
    useCreate.setState({ ...draft, models: [model], modelId: model.id, tasks: initialTasks, activeTask: source.task });
    await act(async () => renderCreate());
    await open();
    act(() => {
      scale().value = "4";
      scale().dispatchEvent(new Event("change", { bubbles: true }));
      dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    });
    act(() => { submit(); submit(); });
    expect(orders).toEqual([sent]);
    expect(useCreate.getState()).toMatchObject({ tasks: initialTasks, submitting: true });
    expect(streams).toEqual([]);
    expect(button(en.upscale.submitting, dialog()!).disabled).toBe(true);

    await act(async () => accepted.resolve(Response.json({
      id: "upscale-task", units: [{ index: 0, job_id: "upscale-job", seed: 42 }],
    })));
    const queued = useCreate.getState().tasks;
    expect(queued.slice(1)).toEqual(initialTasks);
    expect(queued[0]).toMatchObject({
      id: "upscale-task", operation: "upscale", source: source.id, project,
      units: [{ index: 0, jobId: "upscale-job", seed: 42, status: "queued", work: null, size: { width: 2048, height: 1536 } }],
    });
    expect(streams).toEqual(["/jobs/upscale-job/events"]);
    expect(dialog()).toBeNull();
    expect(shownOf(useCreate.getState()).unit?.work).toBe(source.id);

    await open();
    act(() => {
      scale().value = "1.5";
      scale().dispatchEvent(new Event("change", { bubbles: true }));
      dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    });
    act(() => { submit(); });
    expect(orders[1]).toEqual({ ...sent, scale: { kind: "factor", factor: 1.5 } });
    await act(async () => refused.resolve(Response.json({
      error: "upscale_refused", detail: "Fixture service refused Upscale",
    }, { status: 422 })));
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(en.upscale.refused);
    expect(scale().value).toBe("1.5");
    expect(dialog()?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
    expect(useCreate.getState()).toMatchObject({
      ...draft, activeTask: source.task, activeUnit: 0, submitting: false, submitError: "Fixture service refused Upscale",
    });
    expect(useCreate.getState().tasks).toEqual(queued);
    expect(streams).toEqual(["/jobs/upscale-job/events"]);
    expect(shownOf(useCreate.getState()).unit?.work).toBe(source.id);

    act(() => { submit(); });
    expect(orders).toHaveLength(3);
    expect(orders[2]).toEqual(orders[1]);
    act(() => {
      root.render(null);
      setCurrentProjectId(next.project);
      useCreate.getState().select(next.task);
    });
    await act(async () => renderCreate());
    expect(dialog()).toBeNull();
    await act(async () => late.resolve(Response.json({
      id: "late-task", units: [{ index: 0, job_id: "late-job", seed: 43 }],
    })));
    expect(dialog()).toBeNull();
    expect(useCreate.getState()).toMatchObject({ activeTask: next.task, held: null, submitting: false });
    expect(shownOf(useCreate.getState()).unit?.work).toBe(next.id);
    expect(useCreate.getState().tasks[0]).toMatchObject({ id: "late-task", source: source.id, project });

    await act(async () => button(en.create.go).click());
    expect(orders).toHaveLength(4);
    expect(orders[3]).toEqual({
      model: model.id, prompt: draft.prompt, width: 512, height: 512, count: 1, seed: 17, project: next.project,
    });
    expect(useCreate.getState().tasks[0]).toMatchObject({ id: "create-task", operation: "create" });
  } finally {
    act(() => root.unmount());
    host.remove();
    useCreate.setState(previous, true);
    setCurrentProjectId(previousProject);
    vi.unstubAllGlobals();
  }
  expect(close).toHaveBeenCalledTimes(streams.length);
});
