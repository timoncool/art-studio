import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import HudGroup from "../src/components/create/HudGroup";
import EditHud from "../src/components/create/EditHud";
import type { PanelId } from "../src/components/create/hudGeometry";
import ru from "../src/locales/ru.json";

const i18n = createInstance();
let host: HTMLDivElement;
let root: Root;
const dock = vi.fn();
const ids: PanelId[] = ["tools", "model", "quality", "extras", "options", "layers", "history"];

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.init({ lng: "ru", resources: { ru: { translation: ru } } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  dock.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  for (const id of ids) localStorage.removeItem("art:hud3:" + id);
  localStorage.removeItem("art:hud3:order:edit");
  localStorage.removeItem("art:hud3:order:generation");
  vi.unstubAllGlobals();
});

function render(id: PanelId, forceDock = false, hidden = false) {
  act(() => root.render(
    <I18nextProvider i18n={i18n}>
      <div hidden={hidden} inert={hidden} className="cr-edit-dock">
        <EditHud id={id} className={"cr-hud-" + id} label={id} forceDock={forceDock} onDock={dock}
          place={() => ({ x: 50, y: 40, w: 260, h: 210 })}>
          <input defaultValue="draft" />
        </EditHud>
      </div>
    </I18nextProvider>
  ));
}

it("uses one labelled handle on the toolbar and recovers a folded legacy toolbar", () => {
  localStorage.setItem("art:hud3:tools", JSON.stringify({ x: 20, y: 40, w: 52, h: 200, docked: true, collapsed: true }));
  render("tools");
  const hud = host.querySelector<HTMLElement>(".cr-hud-tools")!;
  expect(hud.dataset.folded).toBe("false");
  expect(hud.querySelectorAll(".cr-hud-head button")).toHaveLength(1);
  const grip = hud.querySelector<HTMLButtonElement>(".cr-hud-grip")!;
  expect(grip.hasAttribute("aria-expanded")).toBe(false);
  expect(grip.title).toBe(ru.canvas.detachTools);
  expect(grip.getAttribute("aria-label")).toBe(grip.title);
  grip.focus();
  act(() => grip.click());
  expect(hud.parentElement).toBe(document.body);
  expect(document.activeElement).toBe(grip);
  expect(grip.title).toBe(ru.canvas.dockTools);
  expect(grip.getAttribute("aria-label")).toBe(grip.title);
  act(() => grip.click());
  expect(host.contains(hud)).toBe(true);
  expect(hud.dataset.folded).toBe("false");
  expect(dock).toHaveBeenCalledOnce();
});

it.each(["model", "quality", "extras", "layers", "options", "history"] as const)("retains %s inputs while the dock hides or temporarily forces compact mode", id => {
  render(id);
  const panel = host.querySelector<HTMLElement>(".cr-hud")!;
  const pin = panel.querySelector<HTMLButtonElement>(".cr-hud-pin, .cr-hud-handle")!;
  const control = panel.querySelector("input")!;
  control.value = "edited";
  act(() => pin.click());
  render(id, false, true);
  expect(panel.parentElement).toBe(document.body);
  expect(panel.closest("[hidden], [inert]")).toBeNull();
  expect(panel.querySelector("input")).toBe(control);
  render(id, true);
  expect(host.contains(panel)).toBe(true);
  expect(panel.dataset.docked).toBe("true");
  expect(panel.querySelector(".cr-hud-pin, .cr-hud-handle")).toBeNull();
  render(id);
  expect(panel.parentElement).toBe(document.body);
  act(() => panel.querySelector<HTMLButtonElement>(".cr-hud-pin, .cr-hud-handle")!.click());
  expect(host.contains(panel)).toBe(true);
  expect(panel.querySelector("input")).toBe(control);
  expect(control.value).toBe("edited");
  expect(dock).toHaveBeenCalledOnce();
});

it("does not dock or fold the toolbar on the synthetic click after dragging", () => {
  render("tools");
  const hud = host.querySelector<HTMLElement>(".cr-hud-tools")!;
  const grip = hud.querySelector<HTMLButtonElement>(".cr-hud-grip")!;
  grip.setPointerCapture = vi.fn();
  grip.hasPointerCapture = () => true;
  const send = (type: string, x: number) => act(() => {
    const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: 60, detail: 1 });
    Object.defineProperty(event, "pointerId", { value: 6 });
    grip.dispatchEvent(event);
  });
  send("pointerdown", 8);
  send("pointermove", 148);
  send("pointerup", 148);
  send("lostpointercapture", 148);
  send("click", 148);
  expect(hud.dataset.docked).toBe("false");
  expect(hud.dataset.folded).toBe("false");
  const left = parseFloat(hud.style.left);
  const key = new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true, cancelable: true });
  act(() => { grip.dispatchEvent(key); });
  expect(key.defaultPrevented).toBe(true);
  expect(parseFloat(hud.style.left)).toBe(left + 1);
  // Native keyboard activation has detail=0; the drag must not consume it.
  act(() => grip.click());
  expect(hud.dataset.docked).toBe("true");
  expect(hud.dataset.folded).toBe("false");
});

it.each(["edit", "generation"] as const)("shares folding, docking and stable order for %s", group => {
  const names: PanelId[] = group === "edit" ? ["options", "layers", "history"] : ["model", "quality", "extras"];
  const key = "art:hud3:order:" + group;
  localStorage.setItem(key, JSON.stringify([names[1], "old", names[1], names[0]]));
  const mount = () => act(() => root.render(<I18nextProvider i18n={i18n}>
    <div className="dock-under-test"><HudGroup group={group}>
      {names.map(id => <EditHud key={id} id={id} className={"cr-hud-" + id} label={id}
        place={() => ({ x: 42, y: 24, w: 280, h: 240 })}><input /></EditHud>)}
    </HudGroup></div>
  </I18nextProvider>));
  mount();
  const panels = () => Array.from(host.querySelectorAll<HTMLElement>(".cr-hud"), node => node.dataset.hudId);
  expect(panels()).toEqual([names[1], names[0], names[2]]);
  const last = host.querySelector<HTMLElement>(".cr-hud-" + names[2])!;
  const input = last.querySelector("input");
  const grip = last.querySelector<HTMLButtonElement>(".cr-hud-grip")!;
  act(() => grip.click());
  expect(grip.getAttribute("aria-expanded")).toBe("false");
  expect(last.querySelector(".cr-hud-body")!.hasAttribute("hidden")).toBe(true);
  act(() => last.querySelector<HTMLButtonElement>(".cr-hud-order button")!.click());
  expect(panels()).toEqual([names[1], names[2], names[0]]);
  act(() => { grip.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true })); });
  expect(panels()).toEqual([names[2], names[1], names[0]]);
  expect(host.querySelector(".cr-hud input")).toBe(input);
  act(() => root.render(null));
  mount();
  expect(panels()).toEqual([names[2], names[1], names[0]]);
  expect(host.querySelector(".cr-hud-grip")?.getAttribute("aria-expanded")).toBe("false");

  const first = host.querySelector<HTMLButtonElement>(".cr-hud-grip")!;
  const target = host.querySelector<HTMLElement>(".cr-hud-" + names[0])!;
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 140, 240, 100));
  first.setPointerCapture = vi.fn();
  first.hasPointerCapture = () => true;
  const drag = (type: string, y: number) => act(() => {
    const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: 120, clientY: y });
    Object.defineProperty(event, "pointerId", { value: 4 });
    first.dispatchEvent(event);
  });
  drag("pointerdown", 10);
  drag("pointermove", 163);
  expect(target.dataset.dropEdge).toBe("after");
  drag("pointercancel", 163);
  expect(target.dataset.dropEdge).toBeUndefined();
  expect(panels()).toEqual([names[2], names[1], names[0]]);
  drag("pointerdown", 10);
  drag("pointermove", 163);
  drag("pointerup", 163);
  expect(panels()).toEqual([names[1], names[0], names[2]]);
  expect(target.dataset.dropEdge).toBeUndefined();
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(panels());
});
