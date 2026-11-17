import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createInstance } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../src/locales/en.json";

/** The stream the studio opens to the page, driven by the test. */
class FakeStream {
  static last: FakeStream | null = null;
  onmessage: ((message: { data: string }) => void | Promise<void>) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeStream.last = this;
  }
  close() {}
  async send(data: unknown) {
    await this.onmessage?.({ data: JSON.stringify(data) });
  }
}

const answers: Array<Record<string, unknown>> = [];
// Nothing answers but the bridge's result post: the stage stays where the test puts it.
vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
  if (String(url).endsWith("/mcp/window/result")) {
    answers.push(JSON.parse(String(init?.body ?? "null")));
    return Promise.resolve(new Response(null, { status: 204 }));
  }
  return new Promise(() => {});
});
vi.stubGlobal("EventSource", FakeStream);
vi.stubGlobal("__APP_VERSION__", "0.0.0");
// The header's news button reads CHANGELOG.md outside the test root, which the test server does not serve.
vi.mock("../src/components/WhatsNew", () => ({ default: () => null }));

const { default: App } = await import("../src/App");
const { BUILT_IN_ID, useLayouts } = await import("../src/lib/layouts");
const { useFrame } = await import("../src/lib/frame");
const { useStore } = await import("../src/store");
const { startBridge } = await import("../src/lib/mcpBridge");
const { MotionGlobalConfig } = await import("motion/react");

// happy-dom rejects a cancelled animation's promise and motion leaves it unhandled; the first-run screen animates in.
MotionGlobalConfig.skipAnimations = true;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

async function mount() {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n }, createElement(App))));
}

async function toStage(stage: "setup" | "offline" | "ready") {
  await act(async () => { useStore.setState({ stage }); });
}

function pressF1() {
  act(() => { (document.activeElement ?? window).dispatchEvent(new KeyboardEvent("keydown", { key: "F1", code: "F1", bubbles: true, cancelable: true })); });
}

const panel = () => document.querySelector("[data-help-panel]");

// The panel's file loads lazily; awaiting the same module inside act lets React take it in there.
async function panelShown() {
  await act(async () => { await import("../src/components/shell/HelpPanel"); });
  expect(panel()).not.toBeNull();
}

beforeEach(() => {
  localStorage.clear();
  useLayouts.setState({ kept: { custom: [], active: BUILT_IN_ID } });
  useFrame.setState({ helpOpen: false, helpFocus: false, helpTopic: null, helpQuery: "" });
  useStore.setState({ stage: "boot", section: "create" });
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

describe("the help in every stage of the window", () => {
  it("opens by F1 on the first-run screen", async () => {
    await mount();
    await toStage("setup");
    pressF1();
    expect(useFrame.getState().helpOpen).toBe(true);
    await panelShown();
    expect(panel()!.getAttribute("data-help-panel")).toBe("docked");
    act(() => { document.querySelector<HTMLButtonElement>(`button[aria-label="${en.frame.help.detach}"]`)!.click(); });
    expect(panel()!.getAttribute("data-help-panel")).toBe("floating");
  });

  it("opens by F1 on the screen that says the service does not answer", async () => {
    await mount();
    await toStage("offline");
    pressF1();
    await panelShown();
    pressF1();
    expect(useFrame.getState().helpOpen).toBe(false);
    expect(panel()).toBeNull();
  });

  it("does not open by itself when the window turns ready", async () => {
    await mount();
    await toStage("setup");
    expect(panel()).toBeNull();
    await toStage("ready");
    expect(useFrame.getState().helpOpen).toBe(false);
    expect(panel()).toBeNull();
  });

  it("stays as it was across the turn to ready: open in setup, still open, the same panel", async () => {
    await mount();
    await toStage("setup");
    pressF1();
    await panelShown();
    const before = panel();
    await toStage("ready");
    expect(useFrame.getState().helpOpen).toBe(true);
    expect(panel()).toBe(before);
  });

  it("shows the help it answers ui_open_help with, on the first-run screen and offline", async () => {
    startBridge();
    const stream = FakeStream.last!;
    await stream.send({ window: 1 });
    await mount();
    for (const [at, stage] of (["setup", "offline"] as const).entries()) {
      await act(async () => { useFrame.getState().closeHelp(); });
      await toStage(stage);
      expect(panel()).toBeNull();
      answers.length = 0;
      await act(async () => { await stream.send({ id: `h${at}`, window: 1, command: "open_help", args: {} }); });
      expect(answers).toEqual([{ id: `h${at}`, result: { open: "help" } }]);
      await panelShown();
    }
  });
});
