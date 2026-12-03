import { act, createRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import HistoryPanel from "../src/components/create/prompt/HistoryPanel";
import PromptField from "../src/components/create/prompt/PromptField";
import { setCurrentProjectId } from "../src/components/projects/current";
import { usePromptHistory } from "../src/components/projects/historyStore";
import en from "../src/locales/en.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const i18n = createInstance();
const editor = createRef<HTMLTextAreaElement>();
const button = createRef<HTMLButtonElement>();
const project = "current-project";
const history = [
  { prompt: "newest prompt", at: 2 },
  { prompt: "older prompt", at: 1 },
];

let host: HTMLDivElement;
let root: Root;

function Harness() {
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);
  return (
    <div className="cr-composer">
      <button ref={button} onClick={() => setOpen(!open)}>History</button>
      <PromptField boxRef={editor} value={value} onChange={setValue} placeholder="Prompt" wildcards={["colors", "coffee"]} />
      {open && <HistoryPanel anchor={button} onClose={() => setOpen(false)} onUse={setValue} />}
    </div>
  );
}

beforeAll(async () => {
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
});

beforeEach(async () => {
  const fetch = vi.fn(async (url: string) =>
    url.endsWith(`/prompts/history?project=${project}`) ? Response.json({ history, kept: 100 }) : Response.json([]));
  vi.stubGlobal("fetch", fetch);
  setCurrentProjectId(project);
  await usePromptHistory.getState().refresh();
  expect(fetch.mock.calls[0][0]).toMatch(/\/prompts\/history\?project=current-project$/);
  expect(usePromptHistory.getState().items).toEqual(history);

  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<I18nextProvider i18n={i18n}><Harness /></I18nextProvider>);
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setCurrentProjectId(null);
  usePromptHistory.setState({ items: [], error: null });
  vi.unstubAllGlobals();
});

function type(text: string, start = text.length, end = start, direction: "none" | "backward" = "none") {
  const field = editor.current!;
  act(() => {
    field.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(field, text);
    field.setSelectionRange(start, end, direction);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(key: string, altKey = false, target: HTMLElement = editor.current!) {
  const event = new KeyboardEvent("keydown", { key, altKey, bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(event); });
  return event;
}

it("walks project history and restores the exact draft and selection", () => {
  const draft = "  draft __co \n";
  type(draft, 12, 13, "backward");
  const field = editor.current!;
  expect(field.getAttribute("aria-expanded")).toBe("true");
  const windowShortcut = vi.fn();
  window.addEventListener("keydown", windowShortcut);
  try {
    expect(press("ArrowUp", true).defaultPrevented).toBe(true);
    expect(field.value).toBe(history[0].prompt);
    press("ArrowUp", true);
    expect(field.value).toBe(history[1].prompt);
    press("ArrowUp", true);
    expect(field.value).toBe(history[1].prompt);
    press("ArrowDown", true);
    expect(field.value).toBe(history[0].prompt);
    press("ArrowDown", true);
    expect(field.value).toBe(draft);
    expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([12, 13, "backward"]);
    expect(windowShortcut).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("keydown", windowShortcut);
  }
});

it("uses a manual edit as the next draft instead of returning to the abandoned draft", () => {
  type("abandoned draft");
  press("ArrowUp", true);
  press("ArrowUp", true);
  const edited = `${history[1].prompt} `;
  type(edited, 4);
  press("ArrowDown", true);
  expect(editor.current!.value).toBe(edited);
  expect(editor.current!.selectionStart).toBe(4);
  press("ArrowUp", true);
  expect(editor.current!.value).toBe(history[0].prompt);
  press("ArrowDown", true);
  expect(editor.current!.value).toBe(edited);
  expect(editor.current!.selectionStart).toBe(4);
});

it("leaves text and selection alone for plain arrows and empty history", () => {
  type("keep this draft", 2, 6);
  expect(press("ArrowUp").defaultPrevented).toBe(false);
  expect(press("ArrowDown").defaultPrevented).toBe(false);
  usePromptHistory.setState({ items: [] });
  press("ArrowUp", true);
  press("ArrowDown", true);
  const field = editor.current!;
  expect(field.value).toBe("keep this draft");
  expect([field.selectionStart, field.selectionEnd]).toEqual([2, 6]);
});

it("focuses panel search on open and returns focus to the unchanged editor on close", async () => {
  type("keep this draft", 5);
  const opener = button.current!;
  act(() => { opener.focus(); opener.click(); });
  await act(async () => {
    await vi.waitFor(() => {
      expect(document.activeElement?.getAttribute("aria-label")).toBe(en.create.history.search);
    });
  });
  const search = document.activeElement as HTMLInputElement;
  press("Escape", false, search);
  expect(document.querySelector(".pf-history")).toBeNull();
  expect(document.activeElement).toBe(editor.current);
  expect(editor.current!.value).toBe("keep this draft");
  expect(editor.current!.selectionStart).toBe(5);
});
