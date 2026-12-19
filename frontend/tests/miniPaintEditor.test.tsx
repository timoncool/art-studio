import { createInstance } from "i18next";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MiniPaintEditor from "../src/components/editor/MiniPaintEditor";
import { useEditor } from "../src/components/editor/editorStore";
import { BASE } from "../src/lib/api";
import en from "../src/locales/en.json";
import ru from "../src/locales/ru.json";

type Call = { url: string; method: string };
type Reply = Response | Promise<Response>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

let calls: Call[];
let reply: (url: string) => Reply;
let host: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls = [];
  reply = () => json({ installed: true });
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes("/editor/")) return Promise.resolve(new Response(null, { status: 204 }));
    calls.push({ url, method: (init?.method ?? "GET").toUpperCase() });
    return Promise.resolve(reply(url));
  }));
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  useEditor.setState({ work: null });
  vi.unstubAllGlobals();
});

const settle = async () => {
  for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

async function open(lng: "en" | "ru" = "en", work = "work-1") {
  const i18n = createInstance();
  await i18n.init({ lng, resources: { [lng]: { translation: lng === "ru" ? ru : en } } });
  useEditor.setState({ work });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<I18nextProvider i18n={i18n}><MiniPaintEditor /></I18nextProvider>));
}

const frame = () => host?.querySelector<HTMLIFrameElement>("iframe.ed-frame") ?? null;
const mainButton = () => host?.querySelector<HTMLButtonElement>(".ed-main") ?? null;
const posts = () => calls.filter((call) => call.method === "POST");

it("opens the installed editor in the interface language", async () => {
  reply = () => json({ installed: true, version: "1.0", bytes: 4096 });
  await open("ru");
  await settle();

  expect(calls).toEqual([{ url: `${BASE}/editor/status`, method: "GET" }]);
  expect(host!.querySelector(".ed-title")?.textContent).toBe(ru.editor.title);
  expect(frame()?.getAttribute("src")).toBe(`/editor/files/@1.0/index.html?lang=ru`);
  expect(host!.querySelector(".ed-card")).toBeNull();
});

it("downloads the editor from the card once and then opens it", async () => {
  const download = deferred<Response>();
  reply = (url) => (url.endsWith("/editor/install") ? download.promise : json({ installed: false, missing: ["index.html"] }));
  await open("en");
  await settle();

  expect(host!.querySelector(".ed-card p")?.textContent).toBe(en.editor.notInstalled);
  const main = mainButton()!;
  expect(main.textContent).toBe(en.editor.install);
  expect(document.activeElement).toBe(main);

  await act(async () => main.click());
  await settle();
  expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
    `GET ${BASE}/editor/status`,
    `POST ${BASE}/editor/install`,
  ]);
  expect(host!.querySelector(".ed-card [role=status]")?.textContent).toBe(en.editor.installing);
  expect(main.disabled).toBe(true);

  await act(async () => main.click());
  await settle();
  expect(posts()).toHaveLength(1);

  await act(async () => download.resolve(json({ installed: true })));
  await settle();
  expect(frame()?.getAttribute("src")).toBe(`/editor/files/index.html?lang=en`);
});

it("shows the failure card and asks the status again on Try again", async () => {
  let attempts = 0;
  reply = () => {
    attempts += 1;
    return attempts === 1 ? Promise.reject(new TypeError("Failed to fetch")) : json({ installed: true });
  };
  await open("en");
  await settle();

  expect(host!.querySelector(".ed-error")?.textContent).toBe(en.editor.installError.replace("{{detail}}", "Failed to fetch"));
  const main = mainButton()!;
  expect(main.textContent).toBe(en.editor.tryAgain);
  expect(document.activeElement).toBe(main);

  await act(async () => main.click());
  await settle();
  expect(calls).toEqual([
    { url: `${BASE}/editor/status`, method: "GET" },
    { url: `${BASE}/editor/status`, method: "GET" },
  ]);
  expect(frame()?.getAttribute("src")).toBe(`/editor/files/index.html?lang=en`);
});

it("refuses an empty status answer and recovers on Try again", async () => {
  let attempts = 0;
  reply = () => {
    attempts += 1;
    return attempts === 1 ? json({}) : json({ installed: false });
  };
  await open("en");
  await settle();

  expect(host!.querySelector(".ed-error")?.textContent).toContain("editor_status_invalid");
  await act(async () => mainButton()!.click());
  await settle();
  expect(host!.querySelector(".ed-card p")?.textContent).toBe(en.editor.notInstalled);
});

it("ignores a status answer for a picture that is no longer open", async () => {
  const stale = deferred<Response>();
  let statusCalls = 0;
  reply = () => {
    statusCalls += 1;
    return statusCalls === 1 ? stale.promise : json({ installed: true });
  };
  await open("en", "work-a");
  await settle();
  expect(frame()).toBeNull();

  await act(async () => useEditor.setState({ work: "work-b" }));
  await settle();
  expect(frame()?.getAttribute("src")).toBe(`/editor/files/index.html?lang=en`);

  await act(async () => stale.resolve(json({ installed: false })));
  await settle();
  expect(frame()).not.toBeNull();
  expect(host!.querySelector(".ed-card")).toBeNull();
});

it("keeps one download when the picture changes in the middle", async () => {
  const download = deferred<Response>();
  reply = (url) => (url.endsWith("/editor/install") ? download.promise : json({ installed: false }));
  await open("en", "work-a");
  await settle();
  await act(async () => mainButton()!.click());
  await settle();
  expect(posts()).toHaveLength(1);

  await act(async () => useEditor.setState({ work: "work-b" }));
  await settle();
  expect(calls.filter((call) => call.url.endsWith("/editor/status"))).toHaveLength(1);
  expect(host!.querySelector(".ed-card")).toBeNull();

  await act(async () => download.resolve(json({ installed: true })));
  await settle();
  expect(useEditor.getState().work).toBe("work-b");
  expect(frame()?.getAttribute("src")).toBe(`/editor/files/index.html?lang=en`);
  expect(posts()).toHaveLength(1);
});

it("closes on Escape and from the card's back button", async () => {
  reply = () => json({ installed: false });
  await open("en");
  await settle();
  expect(host!.querySelector(".ed-overlay")).not.toBeNull();

  act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  await settle();
  expect(useEditor.getState().work).toBeNull();
  expect(host!.querySelector(".ed-overlay")).toBeNull();

  await act(async () => useEditor.setState({ work: "work-2" }));
  await settle();
  await act(async () => host!.querySelector<HTMLButtonElement>(".ed-card .cr-chip")!.click());
  await settle();
  expect(useEditor.getState().work).toBeNull();
  expect(host!.querySelector(".ed-overlay")).toBeNull();
});

it("checks installation again before remounting the same work and never shows a stale iframe", async () => {
  await open();
  await settle();
  expect(frame()).not.toBeNull();
  await act(async () => useEditor.getState().close());
  const check = deferred<Response>();
  reply = () => check.promise;
  await act(async () => useEditor.getState().open("work-1"));
  expect(frame()).toBeNull();
  await act(async () => check.resolve(json({ installed: false })));
  await settle();
  expect(mainButton()?.textContent).toBe(en.editor.install);
});

it("offers component repair when the iframe fails to load", async () => {
  await open();
  await settle();
  await act(async () => { frame()!.dispatchEvent(new Event("error")); });
  expect(host?.querySelector(".ed-problem")?.textContent).toContain(en.editor.notReady);
  await act(async () => host!.querySelector<HTMLButtonElement>(".ed-problem button")!.click());
  await settle();
  expect(posts()).toHaveLength(1);
  expect(host?.querySelector(".ed-problem")).toBeNull();
  expect(frame()?.hidden).toBe(false);
});

it("lets the installed editor stay offline when a newer signed version is available", async () => {
  reply = () => json({ installed: true, version: "4.16.0", update: "4.20.0" });
  await open();
  await settle();
  expect(host?.textContent).toContain("4.20.0");
  expect(mainButton()?.textContent).toBe(en.editor.update);
  await act(async () => host!.querySelector<HTMLButtonElement>(".ed-card .cr-chip")!.click());
  expect(posts()).toHaveLength(0);
  expect(frame()?.getAttribute("src")).toBe("/editor/files/@4.16.0/index.html?lang=en");
});

it("opens all resources from the new revision after the explicit update", async () => {
  reply = url => url.endsWith("/editor/install")
    ? json({ installed: true, version: "4.20.0" })
    : json({ installed: true, version: "4.16.0", update: "4.20.0" });
  await open();
  await settle();
  await act(async () => mainButton()!.click());
  await settle();
  expect(posts()).toHaveLength(1);
  expect(frame()?.getAttribute("src")).toBe("/editor/files/@4.20.0/index.html?lang=en");
});

it("owns Save in the editor header without firing global project shortcuts", async () => {
  await open();
  await settle();
  const globalSave = vi.fn();
  window.addEventListener("keydown", globalSave);
  try {
    const key = new KeyboardEvent("keydown", { key: "ы", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => { host!.querySelector(".ed-head button")!.dispatchEvent(key); });
    expect(key.defaultPrevented).toBe(true);
    expect(globalSave).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("keydown", globalSave);
  }
});

it("restores focus to the opener when returning from the editor", async () => {
  const trigger = document.body.appendChild(document.createElement("button"));
  try {
    trigger.focus();
    await open();
    await settle();
    await act(async () => host!.querySelector<HTMLButtonElement>(".ed-back")!.click());
    expect(document.activeElement).toBe(trigger);
  } finally {
    trigger.remove();
  }
});

it("requests the same source on a second iframe load and ignores the first late failure", async () => {
  await open();
  await settle();
  const el = frame()!;
  const doc = document.implementation.createHTMLDocument();
  Object.defineProperty(el, "contentDocument", { value: doc });
  Object.defineProperty(el, "contentWindow", { value: { document: doc, Layers: { insert: vi.fn() } } });
  const old = deferred<Response>();
  const request = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(new Response(null, { status: 410 }));
  vi.stubGlobal("fetch", request);
  await act(async () => { el.dispatchEvent(new Event("load")); });
  await act(async () => { el.dispatchEvent(new Event("load")); });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0][0]).toBe(request.mock.calls[1][0]);
  await act(async () => old.resolve(new Response(null, { status: 404 })));
  expect(host?.querySelector(".ed-problem")?.textContent).toContain("410");
  expect(host?.querySelector(".ed-save")).toBeNull();
});
