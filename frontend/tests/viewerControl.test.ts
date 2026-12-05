import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCreate } from "../src/components/create/createStore";
import { setCurrentProjectId } from "../src/components/projects/current";
import { useProjects } from "../src/components/projects/projectStore";
import Hotkeys from "../src/components/shell/Hotkeys";
import Lightbox from "../src/components/viewer/Lightbox";
import { art, type ModelCard, type Task, type Work } from "../src/lib/art";
import type { ControlEdit, ControlMap, ControlPlan } from "../src/lib/controlClient";
import { QUEUE_CHANGED, type ChangeNotice } from "../src/lib/mcpBridge";
import en from "../src/locales/en.json";

const model: ModelCard = {
  id: "mock", name: "Mock", engine: "mock", engine_name: "Mock", family: "mock", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: true, references: 1, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: false },
  defaults: { width: 512, height: 512, steps: 2, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
};

const items = ["A", "B"].map((id) => ({ id, prompt: `Picture ${id}`, width: 512, height: 512 }));
const works: Work[] = items.map((item) => ({
  ...item, created_at: 0, file: `${item.id}.png`, operation: "create", favorite: false, disliked: false,
  recipe: { model: "mock", prompt: item.prompt, width: item.width, height: item.height, seed: 1 },
  origin: { engine: "mock", engine_version: "1", model: "mock", family: "mock", place: "local", seed: 1, settings: {} },
  timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
}));
const steps = { repeat: async () => null };
const map: ControlMap = { kind: "color", input: { id: "map-A", width: 512, height: 512 }, preview_url: "/inputs/map-A" };

const planFor = (edit: ControlEdit): ControlPlan => ({
  mode: "reference", disabled: ["strength", "start", "end", "native"],
  recipe: { ...edit.recipe, width: 512, height: 512, source: { work: "A", strength: 0.6 }, references: [{ input: "map-A" }] },
  plan: { fit: "fits", vram_bytes: 0, ram_bytes: 0, seconds: null, strategy: "mock" },
  problems: [], time_source: "unknown", time_stale: false,
});

describe("the Lightbox control action", () => {
  const i18n = createInstance();
  let host: HTMLDivElement;
  let root: Root;
  let cards: ModelCard[];
  let modelsReply: () => Response;
  let mapReply: () => Response;
  let planReply: (edit: ControlEdit) => Response | Promise<Response>;
  let submitReply: (edit: ControlEdit) => Response | Promise<Response>;
  let requests: { route: string; body: unknown }[];
  const onChange = vi.fn<(id: string) => void>();
  const onClose = vi.fn<() => void>();
  const fetchFixture = async (url: string, init?: RequestInit) => {
    const path = new URL(url, "http://localhost").pathname;
    if (path === "/models") return modelsReply();
    if (path === "/projects") return Response.json({ projects: [], total: 0 });
    if (path === "/mcp/status") return Response.json({ document_tools: [] });
    const work = works.find(({ id }) => path === `/works/${id}`);
    if (work) return Response.json(work);
    if (path.startsWith("/control/")) {
      expect(init?.method).toBe("POST");
      const body: unknown = JSON.parse(String(init?.body));
      requests.push({ route: path, body });
      if (path === "/control/maps") return mapReply();
      if (path === "/control/plan") return planReply(body as ControlEdit);
      if (path === "/control/submit") return submitReply(body as ControlEdit);
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const render = (currentId = "A", showSteps = true) => root.render(createElement(I18nextProvider, { i18n },
    createElement(Hotkeys),
    createElement(Lightbox, { items, currentId, steps: showSteps ? steps : undefined, onChange, onClose })));
  const dialog = () => document.querySelector<HTMLDialogElement>(".lx-overlay dialog[open]");
  const button = (label: string, area: ParentNode = dialog()!) => [...area.querySelectorAll("button")].find((one) => one.textContent === label)!;
  const toolbarButton = (label: string) => button(label, document.querySelector(".lx-steps")!);
  const open = () => act(async () => toolbarButton(en.viewer.steps.asControl).click());
  const input = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => act(() => {
    const prototype = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const write = (words: string) => input(dialog()!.querySelector("textarea")!, words);
  const previewImage = () => dialog()!.querySelector("img")!;
  const imageEvent = (type: "load" | "error") => act(() => {
    previewImage().dispatchEvent(new Event(type));
  });
  const press = async (target: Element, key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    await act(async () => { target.dispatchEvent(event); });
    return event;
  };

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", fetchFixture);
    onChange.mockClear();
    onClose.mockClear();
    requests = [];
    cards = [model];
    modelsReply = () => Response.json({ models: cards });
    mapReply = () => Response.json(map);
    planReply = (edit) => Response.json(planFor(edit));
    submitReply = (edit) => {
      const task: Task = { id: "task-A", recipe: planFor(edit).recipe, units: [] };
      return Response.json(task);
    };
    setCurrentProjectId("project-A");
    useCreate.setState({ start: { input: "B", size: { width: 768, height: 512 } }, prompt: "Unrelated Create prompt" });
    await i18n.init({ lng: "en", resources: { en: { translation: en } } });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => render());
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    setCurrentProjectId(null);
    useCreate.setState(useCreate.getInitialState(), true);
    vi.unstubAllGlobals();
  });

  it.each(["button", "menu item", "menu item with removed trigger"])("opens the palette from a %s and restores Lightbox focus after Escape", async (start) => {
    const restoreTo = toolbarButton(start === "button" ? en.viewer.steps.asControl : en.viewer.steps.repeat);
    const viewer = document.querySelector(".lx-overlay")!;
    let opener = restoreTo;
    if (start !== "button") {
      await act(async () => restoreTo.click());
      opener = viewer.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    }
    opener.focus();
    expect(document.activeElement).toBe(opener);
    const shortcut = { code: "KeyK", ctrlKey: true };
    await press(opener, "k", shortcut);
    const search = document.querySelector<HTMLInputElement>("[data-command-palette] input")!;
    expect(document.activeElement).toBe(search);
    input(search, en.viewer.steps.asControl);
    expect(document.querySelector('[data-command-palette] [role="option"]')?.textContent).toContain(en.viewer.steps.asControl);
    await press(search, "Enter");
    expect(dialog()).not.toBeNull();
    expect(document.querySelector("[data-command-palette]")).toBeNull();
    if (start !== "button") expect(opener.isConnected).toBe(false);
    if (start === "menu item with removed trigger") {
      await act(async () => render("A", false));
      expect(restoreTo.isConnected).toBe(false);
      expect(dialog()).not.toBeNull();
    }

    const close = button(en.a11y.close);
    close.focus();
    expect((await press(close, "k", shortcut)).defaultPrevented).toBe(true);
    expect(document.querySelector("[data-command-palette]")).toBeNull();
    expect(document.activeElement).toBe(close);
    expect((await press(close, "ArrowDown")).defaultPrevented).toBe(false);
    expect((await press(close, "Enter")).defaultPrevented).toBe(false);
    await press(close, "ArrowRight");
    expect(onChange).not.toHaveBeenCalled();
    await press(close, "Escape");
    expect(dialog()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    const expectedFocus = start === "menu item with removed trigger" ? viewer : restoreTo;
    expect(document.activeElement).toBe(expectedFocus);
    await press(expectedFocus, "ArrowRight");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("B");
  });

  it("retries a failed model request in the same dialog without changing the draft or queuing", async () => {
    const retry = vi.fn(() => Response.json({ models: cards })).mockImplementationOnce(() =>
      Response.json({ error: "models_unavailable", detail: "Models are temporarily unavailable." }, { status: 503 }));
    modelsReply = retry;
    mapReply = () => Response.json({ ...map, kind: "pose" } satisfies ControlMap);
    await open();
    const panel = dialog()!;
    expect(panel.querySelector('[role="alert"]')?.textContent).toBe("Models are temporarily unavailable. (models_unavailable)");
    const kind = panel.querySelector("select")!;
    act(() => {
      kind.value = "pose";
      kind.dispatchEvent(new Event("change", { bubbles: true }));
    });
    write("Change the pose");
    expect(button(en.canvas.text.preview).disabled).toBe(true);
    expect(retry).toHaveBeenCalledTimes(1);
    await act(async () => button(en.canvas.text.retry).click());
    expect(retry).toHaveBeenCalledTimes(2);
    expect(dialog()).toBe(panel);
    expect(panel.querySelector('[role="alert"]')).toBeNull();
    expect(kind.value).toBe("pose");
    expect(panel.querySelector("textarea")?.value).toBe("Change the pose");
    expect(button(en.canvas.text.preview).disabled).toBe(false);
    expect(requests).toEqual([]);
    await act(async () => button(en.canvas.text.preview).click());
    expect(requests).toEqual([
      { route: "/control/maps", body: { kind: "pose", source: { work: "A" } } },
      { route: "/control/plan", body: {
        kind: "pose", mode: "reference", project: "project-A", map_input: "map-A",
        recipe: { model: "mock", operation: "edit", count: 1, prompt: "Change the pose", source: { work: "A" }, seed: expect.any(Number) },
      } },
    ]);
  });

  it("uses A rather than the Create form's B and queues exactly the reviewed request after confirmation", async () => {
    await open();
    write("Recolor the coat");
    await act(async () => button("Preview").click());
    const edit = {
      kind: "color", mode: "reference", project: "project-A", map_input: "map-A",
      recipe: { model: "mock", operation: "edit", count: 1, prompt: "Recolor the coat", source: { work: "A" }, seed: expect.any(Number) },
    };
    expect(requests).toEqual([
      { route: "/control/maps", body: { kind: "color", source: { work: "A" } } },
      { route: "/control/plan", body: edit },
    ]);
    expect(dialog()?.querySelector("img")?.getAttribute("src")).toBe(art.inputUrl("map-A"));
    expect(dialog()?.textContent).toContain("Fits this card");
    expect(button("Queue").disabled).toBe(true);
    imageEvent("load");
    expect(button("Queue").disabled).toBe(false);
    await act(async () => button("Queue").click());
    expect(requests.slice(2)).toEqual([{ route: "/control/submit", body: requests[1].body }]);
    expect(dialog()?.textContent).toContain("Queued");
  });

  it("reports a failed PNG and retries the same map before allowing submission", async () => {
    await open();
    write("Recolor the coat");
    await act(async () => button(en.canvas.text.preview).click());
    const failedImage = previewImage();
    expect(button(en.create.enqueue).disabled).toBe(true);

    imageEvent("error");
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(en.viewer.failed);
    expect(failedImage.hidden).toBe(true);
    expect(button(en.create.enqueue).disabled).toBe(true);
    await act(async () => button(en.canvas.text.retry).click());
    expect(previewImage()).not.toBe(failedImage);
    expect(previewImage().getAttribute("src")).toBe(`${art.inputUrl("map-A")}?retry=1`);
    expect(button(en.create.enqueue).disabled).toBe(true);

    imageEvent("load");
    expect(previewImage().hidden).toBe(false);
    expect(dialog()?.querySelector('[role="alert"]')).toBeNull();
    expect(button(en.create.enqueue).disabled).toBe(false);
    expect(requests.map(({ route }) => route)).toEqual(["/control/maps", "/control/plan"]);
    await act(async () => button(en.create.enqueue).click());
    expect(requests.slice(2)).toEqual([{ route: "/control/submit", body: requests[1].body }]);
  });

  it("notifies the queue when submit succeeds after the dialog closes", async () => {
    let releaseSubmit!: () => void;
    submitReply = (edit) => new Promise<Response>((resolve) => {
      releaseSubmit = () => resolve(Response.json({ id: "task-A", recipe: planFor(edit).recipe, units: [] } satisfies Task));
    });
    const received = vi.fn();
    const listener = (event: Event) => received((event as CustomEvent<ChangeNotice>).detail);
    window.addEventListener(QUEUE_CHANGED, listener);
    try {
      await open();
      write("Recolor the coat");
      await act(async () => button(en.canvas.text.preview).click());
      imageEvent("load");
      await act(async () => button(en.create.enqueue).click());
      expect(requests.map(({ route }) => route)).toEqual(["/control/maps", "/control/plan", "/control/submit"]);
      await press(button(en.a11y.close), "Escape");
      expect(dialog()).toBeNull();
      expect(received).not.toHaveBeenCalled();

      await act(async () => releaseSubmit());
      expect(received).toHaveBeenCalledExactlyOnceWith({ changed: "queue", task: "task-A" });
      expect(dialog()).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(QUEUE_CHANGED, listener);
    }
  });

  it("reports an unavailable preprocessor without substituting a different map or queuing", async () => {
    mapReply = () => Response.json({ error: "control_unavailable", detail: "Pose preprocessing is unavailable." }, { status: 503 });
    await open();
    write("Change the coat");
    act(() => {
      const select = dialog()!.querySelector("select")!;
      select.value = "pose";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Preview").click());
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe("Pose preprocessing is unavailable. (control_unavailable)");
    expect(button("Queue")).toBeUndefined();
    expect(requests).toEqual([{ route: "/control/maps", body: { kind: "pose", source: { work: "A" } } }]);
  });

  it("does not request a map without a model that takes a reference", async () => {
    cards = [{ ...model, caps: { ...model.caps, references: 0 } }];
    await open();
    expect(dialog()?.textContent).toContain("No available model supports refinement.");
    expect(button("Preview").disabled).toBe(true);
    expect(requests).toEqual([]);
  });

  it("shows a blocking plan without enabling submission", async () => {
    planReply = (edit) => {
      const plan = planFor(edit);
      plan.problems = [{
        code: "work_memory", blocks: true, memory: "card", when: "drawing",
        needed_bytes: 2, budget_bytes: 1, text: "Not enough memory.", exits: [],
      }];
      return Response.json(plan);
    };
    await open();
    write("Change the coat");
    await act(async () => button("Preview").click());
    expect(dialog()?.textContent).toContain("Not enough memory.");
    imageEvent("load");
    expect(button("Queue").disabled).toBe(true);
    expect(requests.map(({ route }) => route)).toEqual(["/control/maps", "/control/plan"]);
  });

  it.each(["work", "project"])("discards a pending plan when the %s changes", async (changed) => {
    let releasePlan!: () => void;
    planReply = (edit) => new Promise<Response>((resolve) => {
      releasePlan = () => resolve(Response.json(planFor(edit)));
    });
    await open();
    write("Change the coat");
    await act(async () => button("Preview").click());
    expect(requests.map(({ route }) => route)).toEqual(["/control/maps", "/control/plan"]);
    await act(async () => {
      if (changed === "work") render("B");
      else {
        setCurrentProjectId("project-B");
        useProjects.setState({ current: null });
      }
    });
    expect(dialog()).toBeNull();
    await open();
    await act(async () => releasePlan());
    expect(button("Queue")).toBeUndefined();
    expect(dialog()?.querySelector("img")).toBeNull();
    expect(requests).toHaveLength(2);
  });
});
