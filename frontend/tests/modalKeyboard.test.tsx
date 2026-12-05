import { act } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ConfirmDialog from "../src/components/ConfirmDialog";
import SettingsModal from "../src/components/settings/SettingsModal";
import { topModal } from "../src/lib/modal";
import { useUnsaved } from "../src/lib/unsaved";

vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function press(key: string, shiftKey = false) {
  const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  act(() => document.activeElement!.dispatchEvent(event));
  return event.defaultPrevented;
}

function button(label: string, within: ParentNode = host) {
  const match = Array.from(within.querySelectorAll("button"))
    .find((element) => element.textContent === label);
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

it("wraps around only the current rendered, enabled confirmation controls", () => {
  const render = (showExtra: boolean) => act(() => root.render(
    <ConfirmDialog title="Confirm" message="Continue?" confirmLabel="Proceed"
      onConfirm={vi.fn()} onCancel={vi.fn()} extra={<>
        <div style={{ display: "none" }}><button>CSS hidden</button></div>
        <div hidden><button>Hidden</button></div>
        <button disabled>Disabled</button>
        {showExtra && <button>Extra</button>}
      </>} />,
  ));
  render(true);
  expect(document.activeElement).toBe(button("Proceed"));
  expect(press("Tab")).toBe(true);
  expect(document.activeElement).toBe(button("Extra"));
  expect(press("Tab", true)).toBe(true);
  expect(document.activeElement).toBe(button("Proceed"));
  expect(press("ArrowLeft")).toBe(false);

  render(false);
  expect(press("Tab")).toBe(true);
  expect(document.activeElement).toBe(button("common.cancel"));
  expect(press("Tab")).toBe(false);
  expect(document.activeElement).toBe(button("common.cancel"));
});

it("leaves both confirmation boundaries alone while the nested modal owns Tab", () => {
  act(() => root.render(
    <ConfirmDialog title="Confirm" message="Continue?" confirmLabel="Proceed"
      onConfirm={vi.fn()} onCancel={vi.fn()} extra={<>
        <div role="dialog" aria-modal="true"><button>Nested</button></div>
        <button>Extra</button>
      </>} />,
  ));
  const nested = button("Nested");
  const proceed = button("Proceed");
  const extra = button("Extra");
  expect(topModal(document)).toBe(nested.parentElement);

  proceed.focus();
  const focusExtra = vi.spyOn(extra, "focus");
  expect(press("Tab")).toBe(false);
  expect(document.activeElement).toBe(proceed);
  expect(focusExtra).not.toHaveBeenCalled();
  focusExtra.mockRestore();

  extra.focus();
  const focusProceed = vi.spyOn(proceed, "focus");
  expect(press("Tab", true)).toBe(false);
  expect(document.activeElement).toBe(extra);
  expect(focusProceed).not.toHaveBeenCalled();
  focusProceed.mockRestore();

  nested.focus();
  expect(press("Tab")).toBe(false);
  expect(press("Tab", true)).toBe(false);
  expect(document.activeElement).toBe(nested);
});

it("focuses Cancel for danger, contains pending focus on the dialog, and restores the opener", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const onConfirm = vi.fn(() => pending);
  const onCancel = vi.fn();
  const opener = <button>Opener</button>;
  act(() => root.render(<>{opener}</>));
  button("Opener").focus();
  act(() => root.render(<>{opener}
    <ConfirmDialog title="Delete" message="Delete the item?" confirmLabel="Delete"
      danger onConfirm={onConfirm} onCancel={onCancel} />
  </>));
  const cancel = button("common.cancel");
  const confirm = button("Delete");
  expect(document.activeElement).toBe(cancel);
  expect(press("Tab", true)).toBe(true);
  expect(document.activeElement).toBe(confirm);
  act(() => confirm.click());

  const dialog = host.querySelector('[role="alertdialog"]');
  expect(cancel.disabled).toBe(true);
  expect(confirm.disabled).toBe(true);
  expect(document.activeElement).toBe(dialog);
  expect(press("Tab")).toBe(true);
  expect(press("Tab", true)).toBe(true);
  expect(document.activeElement).toBe(dialog);
  expect(press("Escape")).toBe(true);
  expect(onCancel).not.toHaveBeenCalled();
  expect(onConfirm).toHaveBeenCalledOnce();

  await act(async () => finish());
  act(() => root.render(<>{opener}</>));
  expect(document.activeElement).toBe(button("Opener"));
});

function DirtyPane() {
  useUnsaved("modal-keyboard", true);
  return null;
}

it("wraps Tab from a control portaled into settings by a sibling", () => {
  const onClose = vi.fn();
  const render = (slot?: Element) => act(() => root.render(<>
    <SettingsModal target="models" request={1} panes={{ models: null, cloud: null, network: null }}
      onClose={onClose} />
    {slot && createPortal(<button>Resources</button>, slot)}
  </>));
  render();
  const settings = host.querySelector('[role="dialog"]')!;
  const first = settings.querySelector("button")!;
  render(settings.querySelector("[data-resource-monitor-slot]")!);
  const resources = button("Resources", settings);
  resources.focus();
  expect(press("Tab")).toBe(true);
  expect(document.activeElement).toBe(first);
  expect(press("Tab", true)).toBe(true);
  expect(document.activeElement).toBe(resources);
});

it("wraps settings and gives its guarded confirmation its own focus boundary", () => {
  const onClose = vi.fn();
  act(() => root.render(
    <SettingsModal target="models" request={1} panes={{ models: <DirtyPane />, cloud: null, network: null }}
      onClose={onClose} />,
  ));
  const settings = host.querySelector<HTMLElement>('[role="dialog"]')!;
  const first = settings.querySelector("button")!;
  const done = button("prefs.done", settings);
  first.focus();
  expect(press("Tab", true)).toBe(true);
  expect(document.activeElement).toBe(done);
  expect(press("Tab")).toBe(true);
  expect(document.activeElement).toBe(first);

  done.focus();
  act(() => done.click());
  expect(document.activeElement).toBe(button("common.cancel"));
  expect(press("Tab", true)).toBe(true);
  expect(document.activeElement).toBe(button("shell.unsaved.leave"));
  expect(press("Tab")).toBe(true);
  expect(document.activeElement).toBe(button("common.cancel"));
  expect(press("Escape")).toBe(true);
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.activeElement).toBe(done);
  expect(onClose).not.toHaveBeenCalled();
});
