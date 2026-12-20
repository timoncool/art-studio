import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import EditHud from "../src/components/create/EditHud";
import { railDensity, railOffset, railPosition, railTarget } from "../src/components/create/toolDock";
import ru from "../src/locales/ru.json";

const key = "art:hud3:tools";
const rect = new DOMRect(200, 120, 700, 500);
const i18n = createInstance();
let host: HTMLDivElement, root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.init({ lng: "ru", resources: { ru: { translation: ru } } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  localStorage.removeItem(key);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.removeItem(key);
  vi.unstubAllGlobals();
});

function render() {
  act(() => root.render(<I18nextProvider i18n={i18n}>
    <div className="cr-edit-space">
      <div className="cr-editor-column" />
      <EditHud id="tools" label="Tools" className="cr-hud-tools" place={() => ({ x: 100, y: 60, w: 52, h: 352 })}>
        <div role="toolbar" className="cr-hud-rail" />
      </EditHud>
    </div>
  </I18nextProvider>));
  host.querySelector<HTMLElement>(".cr-edit-space")!.getBoundingClientRect = () => rect;
  const hud = document.querySelector<HTMLElement>(".cr-hud-tools")!;
  const grip = hud.querySelector<HTMLButtonElement>(".cr-hud-grip")!;
  grip.setPointerCapture = vi.fn();
  grip.hasPointerCapture = () => true;
  grip.releasePointerCapture = vi.fn();
  function pointer(type: string, x: number, y: number) {
    act(() => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
      Object.defineProperty(event, "pointerId", { value: 6 });
      grip.dispatchEvent(event);
    });
  }
  return { hud, grip, pointer };
}

it.each([
  ["top", 375, 121, "horizontal"], ["bottom", 375, 620, "horizontal"],
  ["left", 201, 245, "vertical"], ["right", 897, 245, "vertical"],
] as const)("previews and remembers the %s track of the local canvas", (edge, x, y, axis) => {
  const { hud, pointer } = render();
  const tools = hud.querySelector('[role="toolbar"]')!;
  pointer("pointerdown", 225, 315);
  pointer("pointermove", x, y);
  expect(hud.hasAttribute("data-rail-target")).toBe(true);
  expect(hud.dataset.edge).toBe(edge);
  expect(tools.getAttribute("aria-orientation")).toBe(axis);
  pointer("pointerup", x, y);
  expect(hud.hasAttribute("data-rail-target")).toBe(false);
  expect(hud.dataset.docked).toBe("true");
  expect(hud.querySelector('[role="toolbar"]')).toBe(tools);
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ edge, along: 0.25, docked: true });
  act(() => root.render(null));
  expect(render().hud.dataset.edge).toBe(edge);
});

it("detaches in free space, cancels a snap with Escape and redocks the same controls by keyboard", () => {
  const { hud, pointer, grip } = render();
  pointer("pointerdown", 210, 250);
  pointer("pointermove", 530, 300);
  pointer("pointerup", 530, 300);
  expect(hud.parentElement).toBe(document.body);
  const before = hud.style.cssText;
  pointer("pointerdown", 530, 300);
  pointer("pointermove", 375, 121);
  act(() => { grip.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(hud.style.cssText).toBe(before);
  expect(hud.dataset.docked).toBe("false");
  act(() => { grip.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true })); });
  expect(hud.dataset.edge).toBe("bottom");
  expect(host.contains(grip)).toBe(true);
});

it("scales the snap zone with zoom, clamps excess length and ignores invalid saved positions", () => {
  expect(railTarget(rect, 550, 170, 1)).toBeNull();
  expect(railTarget(rect, 550, 170, 2)).toEqual({ edge: "top", along: 0.5 });
  expect(railTarget(rect, 30, 120, 2)).toBeNull();
  expect(railOffset(180, 480, 0.9)).toBe(0);
  expect(railOffset(400, 120, 0.98)).toBe(280);
  expect(railPosition({ along: NaN })).toEqual({ edge: "left", along: 0.5 });
});

it("fits a full palette on a short dock before falling back to single-axis scrolling", () => {
  for (const length of [364, 370, 394, 420, 451, 460, 720]) {
    const { size, gap } = railDensity(length);
    expect(size).toBeGreaterThanOrEqual(24);
    expect(size).toBeLessThanOrEqual(32);
    expect((size + gap) * 10 + 114).toBeLessThanOrEqual(length);
  }
  expect(railDensity(260).size).toBe(24);
  expect(railDensity(720)).toEqual({ size: 32, gap: 3 });
});

it("measures the active edge for compact tool hit targets without switching the saved orientation", () => {
  const { hud, pointer } = render();
  host.querySelector<HTMLElement>(".cr-edit-space")!.getBoundingClientRect = () => new DOMRect(200, 120, 700, 380);
  pointer("pointerdown", 225, 315);
  pointer("pointermove", 201, 245);
  expect(hud.dataset.axis).toBe("column");
  const size = hud.style.getPropertyValue("--rail-size");
  expect(size).toBe("25px");
  // Ten tools and their 1px gaps must fit alongside the grip and swatches.
  expect(113 + (parseInt(size, 10) + 1) * 10).toBeLessThanOrEqual(380);
  pointer("pointermove", 375, 121);
  expect(hud.dataset.axis).toBe("row");
  expect(hud.style.getPropertyValue("--rail-size")).toBe("32px");
  pointer("pointerup", 375, 121);
  expect(hud.dataset.edge).toBe("top");
});
