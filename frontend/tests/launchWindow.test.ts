import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCreate, type TaskView } from "../src/components/create/createStore";
import { MainButton } from "../src/components/create/LaunchButton";
import { StrengthField } from "../src/components/create/LaunchParts";
import { useNow, type Launch } from "../src/components/create/useLaunch";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const show = (element: ReactElement) => act(() => root.render(element));

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

/** Types into a controlled input as a keyboard does: the whole new text, then the input event. */
function type(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")?.set;
  if (!setter) throw new Error("the input has no value setter");
  act(() => {
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("the strength field", () => {
  const field = () => host.querySelector<HTMLInputElement>('input[type="number"]')!;
  beforeEach(() => useCreate.setState({ strength: 60 }));

  it("takes a two-digit value typed digit by digit", () => {
    show(createElement(StrengthField));
    type(field(), "");
    type(field(), "4");
    expect(field().value).toBe("4");
    expect(useCreate.getState().strength).toBe(60);
    type(field(), "40");
    expect(field().value).toBe("40");
    expect(useCreate.getState().strength).toBe(40);
    type(field(), "3");
    type(field(), "35");
    expect(useCreate.getState().strength).toBe(35);
  });
  it("brings a value outside the range into it when the field is left or Enter is pressed", () => {
    show(createElement(StrengthField));
    type(field(), "3");
    act(() => { field().dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(useCreate.getState().strength).toBe(5);
    expect(field().value).toBe("5");
    type(field(), "400");
    act(() => { field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(useCreate.getState().strength).toBe(95);
    expect(field().value).toBe("95");
  });
  it("returns to the kept value when the field is left empty", () => {
    show(createElement(StrengthField));
    type(field(), "");
    act(() => { field().dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(field().value).toBe("60");
    expect(useCreate.getState().strength).toBe(60);
  });
});

describe("the clock of a countdown", () => {
  function Clock({ active }: { active: boolean }) {
    return createElement("output", null, String(useNow(active)));
  }
  const shown = () => Number(host.querySelector("output")!.textContent);

  it("is set to the present the moment something starts, however long the window sat idle", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    show(createElement(Clock, { active: false }));
    expect(shown()).toBe(1_000_000);
    vi.setSystemTime(1_000_000 + 10 * 60_000);
    show(createElement(Clock, { active: false }));
    expect(shown()).toBe(1_000_000);
    show(createElement(Clock, { active: true }));
    expect(shown()).toBe(1_000_000 + 10 * 60_000);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(shown()).toBe(1_000_000 + 10 * 60_000 + 1000);
  });
});

describe("the main button", () => {
  const presses: { ahead?: boolean }[] = [];
  const launch: Launch = { label: "Create", name: "Create", problems: [], stops: [], listOpen: false, closeList: () => {}, go: (options = {}) => { presses.push(options); } };
  const done: TaskView = {
    id: "t1", prompt: "a lake", model: "m1", operation: "create",
    units: [{ jobId: null, index: 0, seed: 1, status: "done", position: null, stage: null, step: 0, steps: 0, pct: 100, frame: 0, work: "w1", size: { width: 64, height: 64 }, error: null, refusal: {} }],
  };
  const click = (element: Element, init: MouseEventInit = {}) => act(() => { element.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init })); });
  const items = () => [...host.querySelectorAll<HTMLButtonElement>('[role="menu"] button')];
  beforeEach(() => {
    presses.length = 0;
    useCreate.setState({ submitting: false, mode: null, start: null, tasks: [], activeTask: null, activeUnit: 0 });
  });

  it("asks for the first place in the queue when Shift is held", () => {
    show(createElement(MainButton, { launch }));
    const main = host.querySelector(".cr-main")!;
    click(main);
    click(main, { shiftKey: true });
    expect(presses).toEqual([{ ahead: false }, { ahead: true }]);
  });
  it("has a menu beside it that sets the mode by hand", () => {
    show(createElement(MainButton, { launch }));
    const caret = host.querySelector<HTMLButtonElement>(".cr-caret")!;
    expect(caret.getAttribute("aria-expanded")).toBe("false");
    click(caret);
    expect(items()).toHaveLength(6);
    expect(items().filter((item) => !item.disabled)).toHaveLength(2);
    expect(items()[0].getAttribute("aria-checked")).toBe("true");
    click(items()[2]);
    expect(useCreate.getState().mode).toBe("refine");
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(presses).toEqual([]);
  });
  it("offers every mode and the four variants once a picture is on screen", () => {
    useCreate.setState({ tasks: [done], activeTask: "t1" });
    show(createElement(MainButton, { launch }));
    click(host.querySelector(".cr-caret")!);
    expect(items().every((item) => !item.disabled)).toBe(true);
    click(items()[1]);
    expect(useCreate.getState().mode).toBe("vary");
    click(host.querySelector(".cr-caret")!);
    expect(items()[1].getAttribute("aria-checked")).toBe("true");
    click(items()[0]);
    expect(useCreate.getState().mode).toBeNull();
  });
});
