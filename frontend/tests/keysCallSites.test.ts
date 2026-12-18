import { createElement, act, useImperativeHandle, type Ref } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import en from "../src/locales/en.json";
import type { ModelCard } from "../src/lib/art";
import type { ModelInstall } from "../src/components/create/useModelInstall";
import type { SurfaceApi } from "../src/components/canvas/CanvasSurface";
import type { StoredDocument } from "../src/components/canvas/canvasTypes";

vi.mock("../src/lib/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/lib/api")>(),
  api: {},
}));
vi.mock("../src/components/create/ModelFit", () => ({ default: () => null }));
const canvasSurface = vi.hoisted(() => ({
  fit: vi.fn(), actual: vi.fn(), toDocument: vi.fn(), toViewport: (point) => point, sample: vi.fn(),
} satisfies SurfaceApi));
vi.mock("../src/components/canvas/CanvasSurface", () => ({
  default: function MockCanvasSurface({ ref }: { ref: Ref<SurfaceApi> }) {
    useImperativeHandle(ref, () => canvasSurface, []);
    return null;
  },
}));
vi.stubGlobal("fetch", () => new Promise(() => {}));

const { start } = await import("../src/components/create/sections/lora/watch");
const { useLora } = await import("../src/components/create/sections/lora/store");
const { useCreate } = await import("../src/components/create/createStore");
const { useFeed } = await import("../src/components/create/feedStore");
const { default: FeedCommands } = await import("../src/components/create/FeedCommands");
const { default: Panel } = await import("../src/components/create/Panel");
const { default: KeysList } = await import("../src/components/shell/KeysList");
const { useFrame } = await import("../src/lib/frame");
const { resetAllKeys, setKeys } = await import("../src/lib/keyStore");
const { OPEN_HELP_EVENT } = await import("../src/lib/settingsNav");
const { useStore } = await import("../src/store");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card = {
  id: "m", name: "m", engine: "mock", engine_name: "Mock", family: "krea2", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: true, negative_prompt: false, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
} as ModelCard;

let prompt: HTMLTextAreaElement;
let opened: Mock<(quick: boolean) => void>;
let stepped: Mock<(dir: "older" | "newer") => void>;
let root: Root | undefined;
let host: HTMLDivElement;
let i18n: ReturnType<typeof createInstance>;

const install: ModelInstall = {
  status: null, downloading: false, asking: null, error: null, statusError: null,
  clearError: vi.fn(), reload: vi.fn(), ask: vi.fn(), start: vi.fn(), pause: vi.fn(), view: vi.fn(),
};

const key = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  prompt.dispatchEvent(event);
  return event;
};

beforeEach(async () => {
  resetAllKeys();
  useStore.setState({ section: "create" });
  useCreate.setState({ models: [card], modelId: "m" });
  opened = vi.fn<(quick: boolean) => void>();
  stepped = vi.fn<(dir: "older" | "newer") => void>();
  useLora.setState({ loadRecent: vi.fn(), load: vi.fn(async () => undefined), applyModel: vi.fn(), open: opened });
  useFeed.setState({ stepPrompt: stepped });
  start();
  const box = document.createElement("div");
  box.className = "cr-composer";
  prompt = document.createElement("textarea");
  box.append(prompt);
  document.body.append(box);
  i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(FeedCommands, { tasks: [], unit: null }))));
});

afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  useFrame.getState().closeHelp();
  resetAllKeys();
  document.querySelectorAll(".cr-composer").forEach((node) => node.remove());
});

describe("the Create settings panel and key list", () => {
  it("reflects the focused help control's live remap and leaves unassigned controls without a shortcut", async () => {
    const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
    const generalHelp = vi.fn();
    window.addEventListener(OPEN_HELP_EVENT, generalHelp, { once: true });
    await act(async () => root!.render(createElement(I18nextProvider, { i18n },
      createElement(Hotkeys), createElement(Panel, { model: undefined, open: true, install }))));
    const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    const help = button(en.frame.hints.panel);
    const pressHelp = (target: HTMLButtonElement, key: string) => {
      const event = new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true });
      target.focus();
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(help.title).toBe(`${en.frame.hints.panel} (F1)`);
    expect(button(en.frame.panel.detach).closest("[data-tip]")?.getAttribute("data-tip")).toBe(en.frame.panel.detach);
    expect(button(en.create.closeSettings).closest("[data-tip]")?.getAttribute("data-tip")).toBe(en.create.closeSettings);
    await act(async () => setKeys("help", ["F4"]));
    expect(help.title).toBe(`${en.frame.hints.panel} (F4)`);
    await act(async () => {
      expect(pressHelp(help, "F1")).toBe(false);
      expect(pressHelp(help, "F4")).toBe(true);
      expect(generalHelp).not.toHaveBeenCalled();
      expect(pressHelp(button(en.frame.panel.detach), "F4")).toBe(true);
    });
    expect(useFrame.getState()).toMatchObject({ helpOpen: true, helpTopic: "settings" });
    expect(generalHelp).toHaveBeenCalledOnce();
    await act(async () => setKeys("help", []));
    expect(help.title).toBe(en.frame.hints.panel);
    expect(pressHelp(help, "F4")).toBe(false);
  });

  it("shows live bindings under their own areas and retains Escape for closing the list", async () => {
    const close = vi.fn();
    await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(KeysList, { onClose: close }))));
    const row = (id: string) => host.querySelector(`[data-action="${id}"]`)!;
    const keyOf = (id: string) => row(id).querySelector("kbd")?.textContent;
    expect(keyOf("create-go")).toBe("Ctrl+Enter");
    expect(keyOf("prompt-create")).toBe("Ctrl+Enter");
    await act(async () => {
      setKeys("create-go", ["J"]);
      setKeys("prompt-create", []);
      setKeys("feed-clear-selection", []);
    });
    expect(row("create-go").closest("section")?.getAttribute("aria-label")).toBe(en.keys.area.feed);
    expect(keyOf("create-go")).toBe("J");
    expect(row("prompt-create").closest("section")?.getAttribute("aria-label")).toBe(en.keys.area.prompt);
    expect(keyOf("prompt-create")).toBeUndefined();
    expect(row("prompt-create").textContent).toContain(en.keys.noKey);
    expect(Array.from(host.querySelectorAll("kbd")).at(-1)?.textContent).toBe("Esc");
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })));
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("canvas shortcuts", () => {
  it("updates mounted tooltips and owns history keys across delayed checkouts", async () => {
    const { default: CanvasWorkspace } = await import("../src/components/canvas/CanvasWorkspace");
    const { createCanvasStore, useCanvas } = await import("../src/components/canvas/canvasStore");
    const { documentApi, documentTools } = await import("../src/components/canvas/canvasApi");
    const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
    const { offerUndo, useUndo } = await import("../src/lib/undo");
    const { art } = await import("../src/lib/art");
    const models = vi.spyOn(art, "models").mockResolvedValue([]);
    const steps = [
      { id: "original", parent: null, timestamp: 1, reason: "open" },
      { id: "edited", parent: "original", timestamp: 2, reason: "edit" },
      { id: "latest", parent: "edited", timestamp: 3, reason: "edit" },
    ];
    let head = "latest";
    let revision = 1;
    const performCheckout: typeof documentApi.checkout = async (pid, id, step) => {
      head = step;
      return { pid, id, head, revision: ++revision };
    };
    const checkout = vi.fn(performCheckout);
    let resumeCheckout: (() => void) | undefined;
    const delayCheckout = () => {
      const pendingCheckout = new Promise<void>((resolve) => { resumeCheckout = resolve; });
      checkout.mockImplementationOnce(async (...args) => {
        await pendingCheckout;
        return performCheckout(...args);
      });
      return () => resumeCheckout!();
    };
    const store = createCanvasStore({
      ...documentApi,
      discover: async () => new Set(documentTools),
      get: async (pid, id): Promise<StoredDocument> => ({
        pid, id, head, revision, active: head, steps, points: [],
        document: { width: 20, height: 18, merged: { hash: "merged" }, work_ids: [],
          stack: [{ kind: "layer", name: "Original", visible: true, opacity: 1, x: 0, y: 0, op: "svg:src-over", png: { hash: "original" } }] },
      }),
      checkout,
    });
    const previous = useCanvas.getState();
    const stop = store.subscribe((next) => useCanvas.setState(next, true));
    const canvasHead = () => useCanvas.getState().tabs[useCanvas.getState().active!].head;
    const button = (title: string) => host.querySelector<HTMLButtonElement>(`.cv-options button[title="${title}"]`);
    const canvasUndo = () => host.querySelector<HTMLButtonElement>(`.cv-options button[aria-label="${en.canvas.undo}"]`)!;
    const hand = () => host.querySelector<HTMLButtonElement>(
      `.canvas-manual-rail[data-key-area="canvas"] button[aria-label="${en.canvas.tool.hand}"]`)!;
    const press = async (init: KeyboardEventInit, target?: HTMLElement) => {
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      await act(async () => {
        if (target) {
          target.focus();
          expect(document.activeElement).toBe(target);
        }
        const focused = document.activeElement!;
        const allowed = focused.dispatchEvent(event);
        // Synthetic Enter does not perform the browser's button activation.
        if (allowed && event.key === "Enter" && focused instanceof HTMLButtonElement) focused.click();
      });
      return event.defaultPrevented;
    };
    const oldUndo = { key: "z", code: "KeyZ", ctrlKey: true };
    const undo = { key: "F5", code: "F5" };
    const redo = { key: "F6", code: "F6" };
    const fit = { key: "F4", code: "F4" };
    const actual = { key: "F7", code: "F7" };
    const enter = { key: "Enter", code: "Enter" };
    const fitLabel = en.keys.action["canvas-fit"];
    const actualLabel = en.keys.action["canvas-actual"];
    const shellUndo = vi.fn();
    const windowKey = vi.fn();
    let undoOffer: number | undefined;

    try {
      await store.getState().openProject("project", "document");
      await act(async () => root!.render(createElement(I18nextProvider, { i18n },
        createElement(CanvasWorkspace), createElement(Hotkeys),
        createElement("button", { type: "button", "data-key-area": "feed" }))));
      const initialUndo = canvasUndo();
      expect(initialUndo.title).toBe(`${en.canvas.undo} (Ctrl+Z)`);
      const fitButton = button(`${fitLabel} (Ctrl+0)`)!;
      const actualButton = button(`${actualLabel} (Ctrl+Alt+0)`)!;
      await act(async () => {
        setKeys("undo", ["F5"]);
        setKeys("redo", ["F6"]);
        setKeys("canvas-fit", ["F4"]);
        setKeys("canvas-actual", ["F7"]);
      });
      expect(initialUndo.title).toBe(`${en.canvas.undo} (F5)`);
      await act(async () => setKeys("undo", []));
      expect(initialUndo.title).toBe(en.canvas.undo);
      expect(initialUndo.getAttribute("aria-label")).toBe(en.canvas.undo);
      await act(async () => setKeys("undo", ["F5"]));
      expect(fitButton.title).toBe(`${fitLabel} (F4)`);
      expect(actualButton.title).toBe(`${actualLabel} (F7)`);
      expect(await press({ key: "0", code: "Digit0", ctrlKey: true }, host.querySelector<HTMLElement>(".cv-viewport")!)).toBe(false);
      expect(await press(fit)).toBe(true);
      expect(await press({ ...fit, repeat: true })).toBe(false);
      expect(await press(actual)).toBe(true);
      expect(canvasSurface.fit).toHaveBeenCalledOnce();

      undoOffer = offerUndo({ words: { key: "canvas.undo" }, undo: shellUndo });
      useUndo.getState().hold(undoOffer);
      window.addEventListener("keydown", windowKey);
      const shellButton = host.querySelector<HTMLButtonElement>('button[data-key-area="feed"]')!;
      const exportButton = host.querySelector<HTMLButtonElement>(".cv-tabs-bar button[aria-expanded]")!;
      const frameButton = host.querySelector<HTMLButtonElement>(`.region-rail button[aria-label="${en.canvasRegion.frame}"]`)!;
      await act(async () => {
        exportButton.click();
        frameButton.click();
      });
      expect(await press(undo, host.querySelector<HTMLInputElement>(".cv-export input")!)).toBe(false);
      expect(await press(undo, host.querySelector<HTMLSelectElement>(".region-options select")!)).toBe(false);
      const modal = host.appendChild(document.createElement("div"));
      modal.setAttribute("aria-modal", "true");
      expect(await press(undo, hand())).toBe(false);
      expect(await press(fit)).toBe(true);
      expect(canvasSurface.fit).toHaveBeenCalledTimes(2);
      modal.remove();
      expect(await press(oldUndo)).toBe(false);
      expect(await press({ ...oldUndo, shiftKey: true })).toBe(false);
      expect(checkout).not.toHaveBeenCalled();
      expect(shellUndo).not.toHaveBeenCalled();

      windowKey.mockClear();
      const initialHand = hand();
      expect(await press({ ...undo, repeat: true }, initialHand)).toBe(false);
      expect(checkout).not.toHaveBeenCalled();
      expect(await press(undo)).toBe(true);
      expect(canvasHead()).toBe("edited");
      expect(initialHand.isConnected).toBe(false);
      expect(document.activeElement?.closest('[data-key-area="canvas"]')).not.toBeNull();
      expect(await press({ ...undo, repeat: true })).toBe(false);
      expect(checkout).toHaveBeenCalledExactlyOnceWith("project", "document", "edited", 1);
      expect(canvasHead()).toBe("edited");
      expect(await press(undo)).toBe(true);
      expect(canvasHead()).toBe("original");
      expect(checkout).toHaveBeenNthCalledWith(2, "project", "document", "original", 2);
      expect(await press(undo, hand())).toBe(false);
      expect(await press({ ...redo, repeat: true })).toBe(false);
      expect(checkout).toHaveBeenCalledTimes(2);
      expect(windowKey).not.toHaveBeenCalled();
      expect(shellUndo).not.toHaveBeenCalled();
      expect(useUndo.getState().items).toContainEqual(expect.objectContaining({ id: undoOffer }));
      expect(await press(undo, shellButton)).toBe(true);
      expect(shellUndo).toHaveBeenCalledOnce();
      expect(windowKey).toHaveBeenCalledOnce();
      expect(canvasHead()).toBe("original");

      expect(await press(redo, hand())).toBe(true);
      expect(checkout).toHaveBeenNthCalledWith(3, "project", "document", "edited", 3);
      expect(canvasHead()).toBe("edited");
      const finishHandCheckout = delayCheckout();
      expect(await press(redo, hand())).toBe(true);
      expect(checkout).toHaveBeenNthCalledWith(4, "project", "document", "latest", 4);
      expect(canvasHead()).toBe("edited");
      await act(async () => {
        shellButton.focus();
        finishHandCheckout();
      });
      expect(canvasHead()).toBe("latest");
      expect(document.activeElement).toBe(shellButton);
      expect(await press(redo, hand())).toBe(false);
      expect(checkout).toHaveBeenCalledTimes(4);
      expect(windowKey).toHaveBeenCalledOnce();
      expect(shellUndo).toHaveBeenCalledOnce();

      const remappedUndo = canvasUndo();
      expect(remappedUndo.title).toBe(`${en.canvas.undo} (F5)`);
      await act(async () => {
        setKeys("undo", []);
        setKeys("redo", []);
        setKeys("canvas-fit", []);
        setKeys("canvas-actual", []);
      });
      expect(remappedUndo.title).toBe(en.canvas.undo);
      expect(button(fitLabel)).not.toBeNull();
      expect(button(actualLabel)).not.toBeNull();
      for (const binding of [oldUndo, undo, redo, fit, actual]) expect(await press(binding)).toBe(false);
      expect(checkout).toHaveBeenCalledTimes(4);
      expect(canvasHead()).toBe("latest");
      expect(canvasSurface.fit).toHaveBeenCalledTimes(2);
      expect(canvasSurface.actual).toHaveBeenCalledOnce();

      await act(async () => setKeys("undo", ["F5"]));
      undoOffer = offerUndo({ words: { key: "canvas.undo" }, undo: shellUndo });
      useUndo.getState().hold(undoOffer);
      const workspace = host.querySelector<HTMLElement>(".cv-workspace")!;
      const finishUndo = delayCheckout();
      const undoButton = canvasUndo();
      expect(await press(enter, undoButton)).toBe(false);
      expect(checkout).toHaveBeenNthCalledWith(5, "project", "document", "edited", 5);
      expect(canvasHead()).toBe("latest");
      expect(undoButton.disabled).toBe(true);
      expect(document.activeElement).toBe(workspace);
      await act(async () => finishUndo());
      expect(canvasHead()).toBe("edited");
      expect(undoButton.isConnected).toBe(false);
      expect(document.activeElement).toBe(workspace);
      windowKey.mockClear();
      expect(await press(undo)).toBe(true);
      expect(checkout).toHaveBeenNthCalledWith(6, "project", "document", "original", 6);
      expect(canvasHead()).toBe("original");
      expect(windowKey).not.toHaveBeenCalled();
      expect(shellUndo).toHaveBeenCalledOnce();

      const finishRedo = delayCheckout();
      const redoButton = host.querySelector<HTMLButtonElement>(`.cv-inspector button[aria-label="${en.canvas.redo}"]`)!;
      expect(await press(enter, redoButton)).toBe(false);
      expect(redoButton.disabled).toBe(true);
      expect(document.activeElement).toBe(workspace);
      await act(async () => finishRedo());
      expect(canvasHead()).toBe("edited");
      expect(document.activeElement).toBe(workspace);

      const finishStep = delayCheckout();
      const historyStep = host.querySelector<HTMLButtonElement>('[data-step-id="latest"] button.cv-step')!;
      expect(await press(enter, historyStep)).toBe(false);
      expect(historyStep.disabled).toBe(true);
      expect(document.activeElement).toBe(workspace);
      await act(async () => {
        shellButton.focus();
        finishStep();
      });
      expect(canvasHead()).toBe("latest");
      expect(checkout).toHaveBeenCalledTimes(8);
      expect(document.activeElement).toBe(shellButton);

      windowKey.mockClear();
      const finishExportCheckout = delayCheckout();
      expect(await press(undo, exportButton)).toBe(true);
      expect(exportButton.disabled).toBe(true);
      expect(document.activeElement).toBe(workspace);
      expect(await press({ ...undo, repeat: true })).toBe(false);
      expect(await press(undo)).toBe(false);
      expect(checkout).toHaveBeenCalledTimes(9);
      expect(canvasHead()).toBe("latest");
      expect(windowKey).not.toHaveBeenCalled();
      expect(shellUndo).toHaveBeenCalledOnce();
      await act(async () => finishExportCheckout());
      expect(canvasHead()).toBe("edited");
      expect(document.activeElement).toBe(workspace);
    } finally {
      window.removeEventListener("keydown", windowKey);
      await act(async () => {
        resumeCheckout?.();
        root!.unmount();
      });
      root = undefined;
      if (undoOffer !== undefined) useUndo.getState().dismiss(undoOffer);
      stop();
      useCanvas.setState(previous, true);
      models.mockRestore();
    }
  });
});

describe("Quick LoRA in the prompt field (the real handler)", () => {
  it("opens on Alt+L", () => {
    const event = key({ key: "l", code: "KeyL", altKey: true });
    expect(opened).toHaveBeenCalledWith(true);
    expect(event.defaultPrevented).toBe(true);
  });

  it("leaves a plain L alone when it is the stored key: the letter is typed", () => {
    setKeys("prompt-lora", ["L"]);
    const event = key({ key: "l", code: "KeyL" });
    expect(opened).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("the palette rows of the real commands", () => {
  it("shows Alt+L beside the LoRA command and Esc beside clear the selection", async () => {
    const { default: CommandPalette } = await import("../src/components/shell/CommandPalette");
    const i18n = createInstance();
    await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
    await act(async () => useFeed.setState({ selection: { ...useFeed.getState().selection, cells: ["a"] } }));
    await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(FeedCommands, { tasks: [], unit: null }), createElement(CommandPalette, { onClose: () => undefined }))));
    const rows = Array.from(document.querySelectorAll('[role="option"]'));
    const keyOf = (text: string) => rows.find((row) => row.textContent?.includes(text))?.querySelector("kbd")?.textContent;
    expect(rows.filter((row) => row.querySelector("kbd")?.textContent === "Alt+L").length).toBe(1);
    expect(keyOf(en.create.feed.cmd.clear)).toBe("Esc");
  });
});

describe("the task list command", () => {
  it("unbound panel commands do not borrow another area's binding", async () => {
    const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
    const { default: Lightbox } = await import("../src/components/viewer/Lightbox");
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const draft = "An unfinished image prompt";
    const before = useCreate.getState();
    const image = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    const items = [{ id: "a", prompt: "A lake", width: 64, height: 64, remote: { file: image, thumb: image } }];
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const search = async (label: string) => {
      const field = host.querySelector<HTMLInputElement>("[data-command-palette] input")!;
      expect(document.activeElement).toBe(field);
      await act(async () => {
        setter.call(field, label);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const row = Array.from(host.querySelectorAll<HTMLElement>('[role="option"]'))
        .find((option) => option.firstElementChild?.textContent === label);
      expect(row).toBeDefined();
      return row!;
    };
    const tasksLabel = i18n.t("keys.showPanel", { name: i18n.t("rail.library") });
    const detailsLabel = i18n.t("keys.showPanel", { name: i18n.t("viewer.parameters") });

    try {
      prompt.value = draft;
      await act(async () => {
        useCreate.setState({ tasksOpen: false, prompt: draft });
        root!.render(createElement(I18nextProvider, { i18n },
          createElement(Hotkeys),
          createElement(FeedCommands, { tasks: [], unit: null }),
          createElement(Lightbox, { items, currentId: "a", onChange: vi.fn(), onClose: vi.fn() })));
      });
      prompt.focus();
      for (let round = 0; round < 2; round += 1) {
        await act(async () => {
          expect(key({ key: "k", code: "KeyK", ctrlKey: true }).defaultPrevented).toBe(true);
        });
        const details = await search(detailsLabel);
        expect(details.querySelector("kbd")?.textContent).toBe(round === 0 ? "I" : "F4");
        if (round === 0) {
          await act(async () => setKeys("viewer-panel", ["F4"]));
          expect(details.querySelector("kbd")?.textContent).toBe("F4");
        }
        const tasks = await search(tasksLabel);
        expect(tasks.querySelector("kbd")).toBeNull();
        await act(async () => tasks.click());
        expect(host.querySelector("[data-command-palette]")).toBeNull();
        expect(useCreate.getState()).toMatchObject({ tasksOpen: true, prompt: draft });
        expect(prompt.value).toBe(draft);
        expect(document.activeElement).toBe(prompt);
      }
    } finally {
      await act(async () => useCreate.setState({ tasksOpen: before.tasksOpen, prompt: before.prompt }));
    }
  });

  it("lists every panel of Create under 'panel' and only shows the task list: run twice it stays open", async () => {
    const { default: CommandPalette } = await import("../src/components/shell/CommandPalette");
    const { default: Hotkeys } = await import("../src/components/shell/Hotkeys");
    const i18n = createInstance();
    await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
    await act(async () => useCreate.setState({ tasksOpen: false }));
    await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(Hotkeys), createElement(FeedCommands, { tasks: [], unit: null }), createElement(CommandPalette, { onClose: () => undefined }))));
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const search = async () => {
      const input = document.querySelector<HTMLInputElement>("input[aria-label]")!;
      await act(async () => { setter.call(input, "panel"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    };
    const row = (name: string) => Array.from(document.querySelectorAll('[role="option"]')).find((li) => li.textContent?.includes(`Show panel: ${name}`));
    await search();
    expect(row("Settings")).toBeDefined();
    expect(row(en.rail.library)).toBeDefined();
    for (let round = 0; round < 2; round += 1) {
      await act(async () => row(en.rail.library)!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
      expect(useCreate.getState().tasksOpen).toBe(true);
      await search();
    }
  });
});

describe("prompt history in the prompt field (the real handler)", () => {
  it("steps back on Alt+Up and forward on Alt+Down", () => {
    expect(key({ key: "ArrowUp", code: "ArrowUp", altKey: true }).defaultPrevented).toBe(true);
    expect(stepped).toHaveBeenLastCalledWith("older");
    key({ key: "ArrowDown", code: "ArrowDown", altKey: true });
    expect(stepped).toHaveBeenLastCalledWith("newer");
  });

  it("leaves a plain letter alone when it is the stored key", () => {
    setKeys("create-feed-prompt-older", ["J"]);
    setKeys("create-feed-prompt-newer", ["K"]);
    expect(key({ key: "j", code: "KeyJ" }).defaultPrevented).toBe(false);
    expect(key({ key: "k", code: "KeyK" }).defaultPrevented).toBe(false);
    expect(stepped).not.toHaveBeenCalled();
  });
});
