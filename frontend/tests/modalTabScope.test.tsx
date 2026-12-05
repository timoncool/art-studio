import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ConfirmDialog from "../src/components/ConfirmDialog";
import SettingsModal from "../src/components/settings/SettingsModal";
import { modalOpen, topModal } from "../src/lib/modal";
import { useModalTab } from "../src/lib/modalTab";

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function TrappedSurface({ id, zIndex, modal = true }: { id: string; zIndex: number; modal?: boolean }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalTab(dialogRef);
  return (
    <div ref={dialogRef} role="dialog" aria-modal={modal} style={{ position: "fixed", zIndex }}>
      <button hidden>Hidden</button>
      <button id={`${id}-first`}>First</button>
      <button id={`${id}-middle`}>Middle</button>
      <button id={`${id}-last`}>Last</button>
      <button disabled>Disabled</button>
    </div>
  );
}

function pressTab(options: KeyboardEventInit = {}, target = document.activeElement!) {
  const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true, ...options });
  act(() => target.dispatchEvent(event));
  return event.defaultPrevented;
}

it("enters only the top modal from outside and leaves interior Tab to the browser", () => {
  act(() => root.render(<>
    <textarea id="background" />
    <TrappedSurface id="top" zIndex={70} />
    <TrappedSurface id="lower" zIndex={68} />
  </>));
  const background = host.querySelector<HTMLTextAreaElement>("#background")!;
  const first = host.querySelector<HTMLButtonElement>("#top-first")!;
  const middle = host.querySelector<HTMLButtonElement>("#top-middle")!;
  const last = host.querySelector<HTMLButtonElement>("#top-last")!;
  background.focus();
  expect(document.activeElement).toBe(background);

  for (const options of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
    expect(pressTab(options)).toBe(false);
    expect(document.activeElement).toBe(background);
  }
  expect(pressTab()).toBe(true);
  expect(document.activeElement).toBe(first);

  background.focus();
  expect(pressTab({ shiftKey: true })).toBe(true);
  expect(document.activeElement).toBe(last);

  host.querySelector<HTMLButtonElement>("#lower-last")!.focus();
  expect(pressTab()).toBe(true);
  expect(document.activeElement).toBe(first);

  middle.focus();
  expect(pressTab()).toBe(false);
  expect(pressTab({ shiftKey: true })).toBe(false);
  expect(document.activeElement).toBe(middle);
  last.focus();
  expect(pressTab()).toBe(true);
  expect(document.activeElement).toBe(first);
});

it("does not enter a nonmodal or background surface and removes the outside listener on unmount", () => {
  const addListener = vi.spyOn(document, "addEventListener");
  const removeListener = vi.spyOn(document, "removeEventListener");
  const render = (layer: "nonmodal" | "foreign" | "none") => act(() => root.render(<>
    <textarea id="outside" />
    {layer !== "none" && <TrappedSurface id="trap" zIndex={68} modal={layer !== "nonmodal"} />}
    {layer === "foreign" && <div role="dialog" aria-modal="true" style={{ position: "fixed", zIndex: 80 }}>
      <button id="foreign-button">Foreign</button>
    </div>}
  </>));

  render("nonmodal");
  const registration = addListener.mock.calls.find(([type, , capture]) => type === "keydown" && capture === true);
  expect(registration).toBeDefined();
  const background = host.querySelector<HTMLTextAreaElement>("#outside")!;
  background.focus();
  expect(pressTab()).toBe(false);
  expect(document.activeElement).toBe(background);

  render("foreign");
  expect(pressTab({ shiftKey: true })).toBe(false);
  expect(document.activeElement).toBe(background);
  const foreign = host.querySelector<HTMLButtonElement>("#foreign-button")!;
  foreign.focus();
  expect(pressTab()).toBe(false);
  expect(document.activeElement).toBe(foreign);

  render("none");
  expect(removeListener).toHaveBeenCalledWith(...registration!);
  background.focus();
  expect(pressTab()).toBe(false);
  expect(document.activeElement).toBe(background);
});

function emulateNativeModalSelector() {
  // Happy DOM exposes showModal() and close(), but not :modal or browser top-layer navigation.
  const query = document.querySelector.bind(document);
  const queryAll = document.querySelectorAll.bind(document);
  const modalDialog = "dialog[open][data-test-native-modal]";
  vi.spyOn(document, "querySelector").mockImplementation((selector) =>
    query(selector === "dialog:modal" ? modalDialog : selector));
  vi.spyOn(document, "querySelectorAll").mockImplementation((selector) =>
    queryAll(selector === "dialog:modal" ? modalDialog : selector));
}

it("leaves a showModal filter's Tab to the browser and resumes the lower Settings trap on close", () => {
  emulateNativeModalSelector();
  const render = (showSettings: boolean) => act(() => root.render(<>
    <dialog style={{ position: "fixed", zIndex: -1 }}>
      <button id="filter-first">Close filters</button>
      <button id="filter-last">Apply filters</button>
    </dialog>
    {showSettings && <SettingsModal target="models" request={1}
      panes={{ models: null, cloud: null, network: null }} onClose={vi.fn()} />}
  </>));
  render(false);
  const filter = host.querySelector("dialog")!;
  const filterFirst = filter.querySelector<HTMLButtonElement>("#filter-first")!;
  const filterLast = filter.querySelector<HTMLButtonElement>("#filter-last")!;
  expect(modalOpen()).toBe(false);
  filter.showModal();
  filter.setAttribute("data-test-native-modal", "");
  filterFirst.focus();
  expect(filter.hasAttribute("aria-modal")).toBe(false);
  expect(modalOpen()).toBe(true);
  expect(modalOpen(true)).toBe(true);

  render(true);
  const settings = host.querySelector('[role="dialog"]')!;
  const first = settings.querySelector("button")!;
  const last = settings.querySelector<HTMLButtonElement>("[data-settings-monitor-slot] button")!;
  const focusFirst = vi.spyOn(first, "focus");
  const focusLast = vi.spyOn(last, "focus");
  expect(topModal(document)).toBe(filter);
  expect(document.activeElement).toBe(filterFirst);
  expect(pressTab({ shiftKey: true })).toBe(false);
  expect(document.activeElement).toBe(filterFirst);
  filterLast.focus();
  expect(pressTab()).toBe(false);
  expect(document.activeElement).toBe(filterLast);

  expect(pressTab({}, last)).toBe(false);
  expect(pressTab({ shiftKey: true }, first)).toBe(false);
  expect(document.activeElement).toBe(filterLast);
  expect(focusFirst).not.toHaveBeenCalled();
  expect(focusLast).not.toHaveBeenCalled();

  filter.close();
  expect(topModal(document)).toBe(settings);
  expect(pressTab({}, document.body)).toBe(true);
  expect(document.activeElement).toBe(first);
  expect(pressTab({ shiftKey: true })).toBe(true);
  expect(document.activeElement).toBe(last);
  expect(pressTab()).toBe(true);
  expect(document.activeElement).toBe(first);
});

it("does not give modal ownership to an open dialog shown with show()", () => {
  emulateNativeModalSelector();
  const render = (showTrap: boolean) => act(() => root.render(<>
    {showTrap && <TrappedSurface id="settings" zIndex={68} />}
    <dialog style={{ position: "fixed", zIndex: 80 }}><button>Filters</button></dialog>
  </>));
  render(false);
  const filter = host.querySelector("dialog")!;
  filter.show();
  expect(filter.open).toBe(true);
  expect(modalOpen()).toBe(false);

  render(true);
  const first = host.querySelector<HTMLButtonElement>("#settings-first")!;
  const last = host.querySelector<HTMLButtonElement>("#settings-last")!;
  filter.querySelector("button")!.focus();
  expect(pressTab({ shiftKey: true })).toBe(true);
  expect(document.activeElement).toBe(last);
  expect(pressTab()).toBe(true);
  expect(document.activeElement).toBe(first);
});

function renderConfirmation(extra: boolean, nested = false) {
  act(() => root.render(
    <ConfirmDialog title="Confirm" message="Continue?" confirmLabel="Proceed" onConfirm={vi.fn()} onCancel={vi.fn()}
      extra={<>
        <div style={{ display: "none" }}><button>CSS hidden</button></div>
        <div hidden><button>Hidden</button></div>
        <button disabled>Disabled</button>
        {nested && <div role="dialog" aria-modal="true"><button>Nested</button></div>}
        {extra && <button>Extra</button>}
      </>} />,
  ));
}

function confirmationButton(label: string) {
  const button = Array.from(host.querySelectorAll("button")).find((element) => element.textContent === label);
  if (!button) throw new Error(`Missing button: ${label}`);
  return button;
}

it("wraps an unoccluded confirmation, skipping hidden and disabled controls", () => {
  renderConfirmation(true);
  const proceed = confirmationButton("Proceed");
  expect(document.activeElement).toBe(proceed);
  expect(pressTab()).toBe(true);
  expect(document.activeElement).toBe(confirmationButton("Extra"));
  expect(pressTab({ shiftKey: true })).toBe(true);
  expect(document.activeElement).toBe(proceed);
  expect(pressTab({ key: "ArrowLeft" })).toBe(false);

  renderConfirmation(false);
  expect(pressTab()).toBe(true);
  expect(document.activeElement).toBe(confirmationButton("common.cancel"));
  expect(pressTab()).toBe(false);
});

it("leaves both confirmation boundaries and nested Tab alone while the nested modal is foreground", () => {
  renderConfirmation(true, true);
  const nested = confirmationButton("Nested");
  expect(topModal(document)).toBe(nested.parentElement);
  const proceed = confirmationButton("Proceed");
  proceed.focus();
  expect(pressTab()).toBe(false);
  expect(document.activeElement).toBe(proceed);
  const extra = confirmationButton("Extra");
  extra.focus();
  expect(pressTab({ shiftKey: true })).toBe(false);
  expect(document.activeElement).toBe(extra);
  nested.focus();
  expect(pressTab()).toBe(false);
  expect(pressTab({ shiftKey: true })).toBe(false);
  expect(document.activeElement).toBe(nested);
});
