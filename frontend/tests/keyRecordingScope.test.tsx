import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Hotkeys from "../src/components/shell/Hotkeys";
import KeysSection from "../src/components/settings/KeysSection";
import { currentOverrides, isRecording, resetAllKeys, setKeys, useKeyAction } from "../src/lib/keyStore";
import en from "../src/locales/en.json";

vi.mock("../src/lib/api", () => ({ api: {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const create = vi.fn();
const fit = vi.fn();
const panelKey = vi.fn();

function Panels() {
  useKeyAction("create-go", create);
  useKeyAction("canvas-fit", fit);
  return (
    <>
      <button type="button" data-key-area="feed" onKeyDown={panelKey}>Create</button>
      <button type="button" data-key-area="canvas" onKeyDown={panelKey}>Canvas</button>
    </>
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  resetAllKeys();
  setKeys("canvas-fit", ["Ctrl+Enter"]);
  const i18n = createInstance();
  await i18n.init({ resources: { en: { t: en } }, lng: "en", defaultNS: "t", interpolation: { escapeValue: false } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <Hotkeys />
        <KeysSection />
        <Panels />
      </I18nextProvider>,
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetAllKeys();
});

async function press(key: string, ctrlKey = false) {
  const event = new KeyboardEvent("keydown", { key, code: key, ctrlKey, bubbles: true, cancelable: true });
  await act(async () => { document.activeElement!.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
}

it("keeps conflicting chords in the recorder, then restores focus and routes by panel", async () => {
  const overrides = currentOverrides();
  const stored = localStorage.getItem("art-studio:keys");
  const row = host.querySelector('[data-action="palette"]')!;
  const add = () => row.querySelector<HTMLButtonElement>('button[aria-label^="Add a key"]')!;
  const createPanel = host.querySelector<HTMLButtonElement>('[data-key-area="feed"]')!;
  const canvasPanel = host.querySelector<HTMLButtonElement>('[data-key-area="canvas"]')!;

  await act(async () => {
    add().focus();
    add().click();
  });
  expect(row.querySelector('[role="status"]')?.textContent).toBe(en.keys.press);

  for (const panel of [createPanel, canvasPanel]) {
    panel.focus();
    await press("Enter", true);
    expect(row.querySelector('[role="alert"]')?.getAttribute("data-tone")).toBe("bad");
    expect(isRecording()).toBe(true);
  }
  expect(create).not.toHaveBeenCalled();
  expect(fit).not.toHaveBeenCalled();
  expect(panelKey).not.toHaveBeenCalled();

  await press("Escape");
  expect(row.querySelector('[role="status"]')).toBeNull();
  expect(isRecording()).toBe(false);
  expect(document.activeElement).toBe(add());
  expect(panelKey).not.toHaveBeenCalled();

  createPanel.focus();
  await press("Enter", true);
  expect(create).toHaveBeenCalledTimes(1);
  expect(fit).not.toHaveBeenCalled();
  canvasPanel.focus();
  await press("Enter", true);
  expect(create).toHaveBeenCalledTimes(1);
  expect(fit).toHaveBeenCalledTimes(1);
  expect(currentOverrides()).toBe(overrides);
  expect(localStorage.getItem("art-studio:keys")).toBe(stored);
});
