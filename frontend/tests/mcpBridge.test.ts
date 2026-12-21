import { domToJpeg } from "modern-screenshot";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Hotkeys from "../src/components/shell/Hotkeys";
import { WINDOW_ID } from "../src/lib/api";
import {
  ASSETS_CHANGED, FAMILIES_CHANGED, HISTORY_CHANGED, JOBS_CHANGED, JOURNAL_CHANGED, PROJECT_CHANGED, PROJECTS_CHANGED, PROMPTS_CHANGED, QUEUE_CHANGED, SETTINGS_CHANGED, WORKS_CHANGED,
  maskSecret, readPage, showChosenOptions, startBridge, takeArgs } from "../src/lib/mcpBridge";
import en from "../src/locales/en.json";

/** The stream the studio opens to the page, driven by the test. */
vi.mock("modern-screenshot", () => ({ domToJpeg: vi.fn(async () => "data:image/jpeg;base64,/9j/2Q==") }));

class FakeStream {
  static last: FakeStream | null = null;
  onmessage: ((message: { data: string }) => void | Promise<void>) | null = null;
  onerror: (() => void) | null = null;
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeStream.last = this;
  }
  close() {}
  async send(data: unknown) {
    await this.onmessage?.({ data: JSON.stringify(data) });
  }
}

const posted: Array<{ url: string; body: Record<string, unknown> }> = [];

beforeAll(() => {
  // happy-dom lays nothing out: every element has a size, so the page reads as visible
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, width: 10, height: 10, top: 0, left: 0, right: 10, bottom: 10, toJSON: () => ({}) });
  vi.stubGlobal("EventSource", FakeStream);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    posted.push({ url, body: JSON.parse(String(init?.body ?? "null")) });
    return new Response(null, { status: 204 });
  }));
  startBridge();
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the page's side of the bridge", () => {
  it("bounds the wait for offscreen media without dropping the screenshot privacy hooks", async () => {
    const stream = FakeStream.last!;
    await stream.send({ window: 7 });
    document.body.innerHTML = '<img loading="lazy" src="/pending-preview">';
    await stream.send({ id: "shot", window: 7, command: "screenshot", args: {} });
    expect(domToJpeg).toHaveBeenCalledWith(document.documentElement, expect.objectContaining({
      timeout: 2000, onCloneEachNode: maskSecret, onCloneNode: showChosenOptions,
    }));
  });

  it("answers a command for its window by the command's id, and ignores another window's", async () => {
    const stream = FakeStream.last!;
    expect(stream.url.endsWith("/mcp/window")).toBe(true);
    await stream.send({ window: 7 });
    document.body.innerHTML = `<button title="Export"><svg></svg></button>`;
    posted.length = 0;
    await stream.send({ id: "w1", window: 8, command: "read_page", args: {} });
    expect(posted.filter((p) => p.url.endsWith("/mcp/window/result"))).toEqual([]);
    await stream.send({ id: "w2", window: 7, command: "read_page", args: {} });
    const answer = posted.find((p) => p.url.endsWith("/mcp/window/result"))!;
    expect(answer.body.id).toBe("w2");
    expect(String((answer.body.result as { text: string }).text)).toContain('button "Export"');
  });

  it("draws a list of the page's copy at the option chosen, not its first", () => {
    const copy = document.createElement("div");
    copy.innerHTML = `<select value="ru"><option value="en" selected>EN</option><option value="ru">RU</option></select>`;
    showChosenOptions(copy);
    const options = Array.from(copy.querySelectorAll("option"));
    expect(options.map((option) => option.hasAttribute("selected"))).toEqual([false, true]);
  });

  it("reads a button's title and caption as separate words", () => {
    document.body.innerHTML = `<button><span>Models</span><span>Local engines and quants</span></button>`;
    expect(readPage()).toContain('button "Models Local engines and quants"');
  });

  it("clicks by label inside an open dialog, not the control of the same name behind it", async () => {
    const stream = FakeStream.last!;
    const clicked: string[] = [];
    document.body.innerHTML = `<button id="behind" title="Delete"><svg></svg></button>
      <div role="alertdialog" aria-modal="true"><button id="cancel">Cancel</button><button id="confirm">Delete</button></div>`;
    for (const id of ["behind", "confirm"]) document.getElementById(id)!.addEventListener("click", () => clicked.push(id));
    posted.length = 0;
    await stream.send({ id: "w9", window: 7, command: "click", args: { text: "Delete" } });
    expect(clicked).toEqual(["confirm"]);
    expect(posted.at(-1)!.body.error).toBeUndefined();
  });

  it("says which command it cannot do on this screen, and refuses a field a command does not take", async () => {
    const stream = FakeStream.last!;
    posted.length = 0;
    await stream.send({ id: "w3", window: 7, command: "editor_segment_split", args: {} });
    expect(String(posted.at(-1)!.body.error)).toContain("cannot do \"editor_segment_split\"");
    await stream.send({ id: "w4", window: 7, command: "read_page", args: { verbose: true } });
    expect(posted.at(-1)!.body).toEqual({ id: "w4", error: "ui_read_page does not take verbose; it takes nothing." });
  });

  it("clicks a control by its label and reports it", async () => {
    const stream = FakeStream.last!;
    const clicked = vi.fn();
    document.body.innerHTML = `<button aria-label="Delete project">x</button>`;
    document.querySelector("button")!.addEventListener("click", clicked);
    posted.length = 0;
    await stream.send({ id: "w5", window: 7, command: "click", args: { text: "delete project" } });
    expect(clicked).toHaveBeenCalledOnce();
    expect(posted.at(-1)!.body).toEqual({ id: "w5", result: { text: "Clicked Delete project." } });
  });

  it("reports the control it clicked by the name it had, with its row, though the click renames it", async () => {
    const stream = FakeStream.last!;
    document.body.innerHTML = `<ul><li data-mcp-row="block 3 Oleg ready: Hi"><button aria-label="Stop">s</button></li></ul>`;
    const button = document.querySelector("button")!;
    button.addEventListener("click", () => button.setAttribute("aria-label", "Play"));
    posted.length = 0;
    await stream.send({ id: "w6", window: 7, command: "click", args: { text: "stop" } });
    expect(posted.at(-1)!.body).toEqual({ id: "w6", result: { text: "Clicked Stop in block 3 Oleg ready: Hi." } });
  });

  it("passes a change on to the screens, but not the window's own list changes", async () => {
    const stream = FakeStream.last!;
    const projects: unknown[] = [];
    const settings: unknown[] = [];
    window.addEventListener(PROJECT_CHANGED, (e) => projects.push((e as CustomEvent).detail));
    window.addEventListener(SETTINGS_CHANGED, (e) => settings.push((e as CustomEvent).detail));
    await stream.send({ changed: "project", pid: "p1", rev: 3, by: "agent" });
    await stream.send({ changed: "settings", by: `window:${WINDOW_ID}` });
    await stream.send({ changed: "settings", by: "agent" });
    expect(projects).toEqual([{ changed: "project", pid: "p1", rev: 3, by: "agent" }]);
    expect(settings).toEqual([{ changed: "settings", by: "agent" }]);
  });

  it("tells the prompt tools to read again when everything may have changed, as after a reconnect", async () => {
    const stream = FakeStream.last!;
    const prompts: unknown[] = [];
    window.addEventListener(PROMPTS_CHANGED, (e) => prompts.push((e as CustomEvent).detail));
    await stream.send({ changed: "everything" });
    expect(prompts).toEqual([{ changed: "everything" }]);
  });

  it("reports the original task_continue command as server-only before and after reconnecting", async () => {
    vi.useFakeTimers();
    try {
      const stream = FakeStream.last!;
      await stream.send({ window: 7 });
      const resume = { id: "resume-selected", command: "task_continue", args: { id: "selected-task" } };
      posted.length = 0;
      await stream.send({ ...resume, window: 7 });

      stream.onerror!();
      await vi.advanceTimersByTimeAsync(2000);
      const reconnected = FakeStream.last!;
      expect(reconnected).not.toBe(stream);
      await reconnected.send({ window: 8 });
      await reconnected.send({ ...resume, window: 7 });
      await reconnected.send({ ...resume, window: 8 });

      const results = posted.filter(({ url }) => url.endsWith("/mcp/window/result"));
      expect(results.map(({ body }) => body)).toEqual([
        { id: "resume-selected", error: expect.stringContaining('cannot do "task_continue"') },
        { id: "resume-selected", error: expect.stringContaining('cannot do "task_continue"') },
      ]);
      expect(posted.some(({ url }) => url.endsWith("/tasks/selected-task/continue"))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("which screens hear a notice of the studio", () => {
    const ALL = { PROJECT_CHANGED, PROJECTS_CHANGED, SETTINGS_CHANGED, JOBS_CHANGED, JOURNAL_CHANGED, WORKS_CHANGED, ASSETS_CHANGED, PROMPTS_CHANGED, QUEUE_CHANGED, HISTORY_CHANGED, FAMILIES_CHANGED };
    /** The events a notice sent through the stream reaches, by their constant's name. */
    const heard = async (notice: Record<string, unknown>): Promise<string[]> => {
      const names: string[] = [];
      const listeners = Object.entries(ALL).map(([name, event]) => {
        const listener = () => names.push(name);
        window.addEventListener(event, listener);
        return () => window.removeEventListener(event, listener);
      });
      await FakeStream.last!.send(notice);
      listeners.forEach((stop) => stop());
      return names.sort();
    };

    it("tells the queue's readers of a change of the queue, and not the prompt tools", async () => {
      expect(await heard({ changed: "queue", why: "finished", jobs: ["j1"] })).toEqual(["QUEUE_CHANGED"]);
      expect(await heard({ changed: "queue", why: "discarded", task: "t1" })).toEqual(["QUEUE_CHANGED"]);
    });

    it("tells the history's readers of a prompt kept in the history, and not the prompt tools", async () => {
      expect(await heard({ changed: "history", pid: "p1", by: "agent" })).toEqual(["HISTORY_CHANGED"]);
      expect(await heard({ changed: "history", pid: "p1", by: `window:${WINDOW_ID}` })).toEqual([]);
    });

    it("tells the readers of models, files and setup of a new catalogue of families, and not the prompt tools", async () => {
      expect(await heard({ changed: "families" })).toEqual(["ASSETS_CHANGED", "FAMILIES_CHANGED", "SETTINGS_CHANGED"]);
    });

    it("tells the prompt tools only of styles and wildcards among the known kinds", async () => {
      expect(await heard({ changed: "styles", style: "s1" })).toEqual(["PROMPTS_CHANGED"]);
      expect(await heard({ changed: "wildcards", name: "animal" })).toEqual(["PROMPTS_CHANGED"]);
    });

    it("tells every screen when everything may have changed or the kind is not known", async () => {
      const everyone = Object.keys(ALL).filter((name) => name !== "JOBS_CHANGED").sort();
      expect(await heard({ changed: "everything", missed: 3 })).toEqual(everyone);
      expect(await heard({ changed: "zzz" })).toEqual(everyone);
    });
  });
});

describe("fullscreen through the window bridge", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const i18n = createInstance();
    await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t" });
    host = document.createElement("div");
    document.body.replaceChildren(host);
    root = createRoot(host);
    await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(Hotkeys))));
    await FakeStream.last!.send({ window: 7 });
    posted.length = 0;
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  });

  it("toggles the current desktop window once per tool call and shares it with the keyboard", async () => {
    let fullscreen = false;
    const invoke = vi.fn(async (command: string, args?: { value: boolean }) => {
      if (command === "plugin:window|is_fullscreen") return fullscreen;
      if (command === "plugin:window|set_fullscreen" && args) {
        fullscreen = args.value;
        return;
      }
      throw new Error(`Unexpected desktop call: ${command}`);
    });
    Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: { invoke } });

    const stream = FakeStream.last!;
    await stream.send({ id: "enter", window: 7, command: "press_key", args: { key: "F10" } });
    expect(posted.at(-1)!.body).toEqual({ id: "enter", result: { fullscreen: true } });
    await stream.send({ id: "exit", window: 7, command: "press_key", args: { key: "F10" } });
    expect(posted.at(-1)!.body).toEqual({ id: "exit", result: { fullscreen: false } });
    expect(invoke.mock.calls).toEqual([
      ["plugin:window|is_fullscreen"],
      ["plugin:window|set_fullscreen", { value: true }],
      ["plugin:window|is_fullscreen"],
      ["plugin:window|is_fullscreen"],
      ["plugin:window|set_fullscreen", { value: false }],
      ["plugin:window|is_fullscreen"],
    ]);

    const key = new KeyboardEvent("keydown", { key: "F10", code: "F10", cancelable: true });
    await act(async () => { window.dispatchEvent(key); });
    expect(key.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(fullscreen).toBe(true));
    expect(invoke.mock.calls.filter(([command]) => command === "plugin:window|set_fullscreen")).toHaveLength(3);

    invoke.mockResolvedValueOnce(true).mockResolvedValueOnce(undefined).mockResolvedValueOnce(true);
    await stream.send({ id: "unchanged", window: 7, command: "press_key", args: { key: "F10" } });
    expect(posted.at(-1)!.body).toEqual({ id: "unchanged", result: { fullscreen: true } });
    expect(invoke.mock.calls.slice(-3)).toEqual([
      ["plugin:window|is_fullscreen"],
      ["plugin:window|set_fullscreen", { value: false }],
      ["plugin:window|is_fullscreen"],
    ]);
  });

  it("reports the browser's gesture requirement instead of claiming the key worked", async () => {
    await FakeStream.last!.send({ id: "browser", window: 7, command: "press_key", args: { key: "F10" } });
    expect(posted.at(-1)!.body).toEqual({
      id: "browser",
      error: expect.stringContaining("requires a user gesture"),
    });
  });
});

describe("what the agent reads of the page", () => {
  it("lists an open dialog first and a list's row as one line with its fields' values", () => {
    document.body.innerHTML = `
      <div data-mcp-context="segment s1 0:01.0→0:02.0 SPK 1: Hi"><button title="Play"><svg></svg></button><textarea>Привет</textarea></div>
      <div role="dialog" aria-modal="true"><button>Cancel</button><button>Delete project</button></div>`;
    const page = readPage();
    const lines = page.split("\n");
    expect(lines[0]).toContain("A dialog is open");
    expect(lines[1]).toMatch(/button "Cancel"$/);
    const row = lines.find((line) => line.startsWith("segment s1"))!;
    expect(row).toMatch(/: e\d+ open, e\d+ Play, e\d+ textarea="Привет"$/);
  });

  it("names a button by its words before its tooltip, and an icon button by its tooltip", () => {
    document.body.innerHTML = `<button title="Take it off the queue">Edit</button><button title="Play"><svg></svg></button>`;
    const page = readPage();
    expect(page).toMatch(/button "Edit"/);
    expect(page).toMatch(/button "Play"/);
  });

  it("keeps a label's title and its hint apart", () => {
    document.body.innerHTML = `<label><input type="checkbox"><span>Even pauses<span class="block">The mix takes the takes</span></span></label>`;
    expect(readPage()).toMatch(/input checkbox "Even pauses The mix takes the takes"/);
  });

  it("names a list by its label's words, not by the options inside the label", () => {
    document.body.innerHTML = `<label>Engine <select><option value="higgs">Higgs Audio</option><option value="drama3">Drama 3</option></select></label>`;
    expect(readPage()).toMatch(/select "Engine" value="higgs"/);
  });

  it("reads a row that is not a control itself as one line without an open entry, under the page's own title", () => {
    document.body.innerHTML = `
      <main data-mcp-page="Speech: Cafe"><h2>Cast</h2>
        <ul><li data-mcp-row="block 1 Anna ready 3.4s: Hi"><button title="Play"><svg></svg></button><textarea>Hi</textarea></li></ul></main>`;
    const lines = readPage().split("\n");
    expect(lines[0]).toBe("Page: Speech: Cafe");
    expect(lines).toContainEqual(expect.stringMatching(/^block 1 Anna ready 3\.4s: Hi: e\d+ Play, e\d+ textarea="Hi"$/));
  });

  it("never reads out a key or a password the user typed, even one its show button reveals", () => {
    document.body.innerHTML = `
      <input type="password" aria-label="OpenRouter key">
      <input type="text" data-mcp-secret aria-label="Proxy password">
      <input type="password" aria-label="Empty key" placeholder="sk-or-...">
      <input type="text" aria-label="Proxy address">
      <div data-mcp-context="row r1"><input type="password" aria-label="Row key"></div>`;
    const [key, shown, , address] = Array.from(document.querySelectorAll("input"));
    key.value = "sk-or-v1-secret-key";
    shown.value = "proxy-pass-123";
    address.value = "http://127.0.0.1:8080";
    document.querySelector<HTMLInputElement>("[data-mcp-context] input")!.value = "sk-or-row-secret";
    const page = readPage();
    for (const typed of ["sk-or-v1-secret-key", "proxy-pass-123", "sk-or-row-secret"]) expect(page).not.toContain(typed);
    expect(page).toMatch(/input password "OpenRouter key" filled/);
    expect(page).toMatch(/input text "Proxy password" filled/);
    expect(page).toMatch(/input password "Empty key" empty placeholder="sk-or-..."/);
    expect(page).toContain('value="http://127.0.0.1:8080"');
    expect(page).toMatch(/row r1: e\d+ open, e\d+ Row key=filled$/m);
  });

  it("masks a revealed secret field in the window's picture", () => {
    document.body.innerHTML = `<input type="text" data-mcp-secret value="proxy-pass-123"><input type="text" value="visible">`;
    const [secretField, plain] = Array.from(document.querySelectorAll("input")).map((input) => input.cloneNode() as HTMLInputElement);
    maskSecret(secretField);
    maskSecret(plain);
    expect([secretField.type, plain.type]).toEqual(["password", "text"]);
  });

  it("refuses unknown arguments by name", () => {
    expect(() => takeArgs("editor_seek", { secs: 3 }, ["seconds", "segment_id"])).toThrow("editor_seek does not take secs; it takes seconds, segment_id.");
    expect(takeArgs("editor_seek", { seconds: 3 }, ["seconds"])).toEqual({ seconds: 3 });
  });
});
