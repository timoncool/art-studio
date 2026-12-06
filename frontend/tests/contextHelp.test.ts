import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import Hint, { Tip } from "../src/components/Hint";
import { useEscapeLayer } from "../src/lib/escape";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const description = "Contextual help for this control.";
const trigger = () => document.querySelector<HTMLElement>(`[role="button"][aria-label="${description}"]`)!;
const tooltip = () => document.querySelector<HTMLElement>('[role="tooltip"]');
let root: Root | undefined;

async function mount(content: ReactNode, host: HTMLElement = document.body.appendChild(document.createElement("div"))) {
  root = createRoot(host);
  await act(async () => root!.render(content));
}

const focus = (target: HTMLElement) => act(async () => target.focus());
const click = (target: HTMLElement) => act(async () => target.click());
async function press(target: HTMLElement, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}

afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("contextual help", () => {
  it.each(["Enter", " "])("activates with %j without passing the key to the surrounding form", async (key) => {
    const submit = vi.fn();
    const formKey = vi.fn();
    await mount(createElement("form", { onSubmit: submit, onKeyDown: formKey },
      createElement(Hint, { text: description }),
      createElement("button", { type: "submit" }, "Apply"),
    ));

    const hint = trigger();
    expect(hint.tabIndex).toBe(0);
    await focus(hint);
    expect(tooltip()?.textContent).toBe(description);
    await press(hint, "Escape");
    expect(tooltip()).toBeNull();
    expect(formKey).not.toHaveBeenCalled();

    expect((await press(hint, key)).defaultPrevented).toBe(true);
    expect(tooltip()?.textContent).toBe(description);
    expect(hint.getAttribute("aria-describedby")).toBe(tooltip()?.id);
    expect(document.activeElement).toBe(hint);
    expect(formKey).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("keeps the first click open after focus without activating the labeled checkbox", async () => {
    const change = vi.fn();
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.addEventListener("change", change);
    label.append(checkbox);
    document.body.append(label);
    // Happy DOM forwards label clicks during bubbling, before a React root above the label can cancel them.
    await mount(createElement(Hint, { text: description }), label.appendChild(document.createElement("span")));

    const hint = trigger();
    await focus(hint);
    expect(tooltip()).not.toBeNull();
    const firstClick = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => { hint.dispatchEvent(firstClick); });
    expect(firstClick.defaultPrevented).toBe(true);
    expect(tooltip()?.textContent).toBe(description);
    expect(checkbox.checked).toBe(false);

    const secondClick = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => { hint.dispatchEvent(secondClick); });
    expect(secondClick.defaultPrevented).toBe(true);
    expect(tooltip()).toBeNull();
    expect(change).not.toHaveBeenCalled();
    expect(checkbox.checked).toBe(false);

    await click(label);
    expect(checkbox.checked).toBe(true);
    expect(change).toHaveBeenCalledOnce();
  });

  it("supports tapping without focus and dismisses on a tap outside", async () => {
    const outsideClick = vi.fn();
    await mount(createElement("div", null,
      createElement(Hint, { text: description }),
      createElement("button", { onClick: outsideClick }, "Other control"),
    ));

    const outside = document.querySelector("button")!;
    for (const target of [trigger(), outside]) {
      await act(async () => {
        target.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true }));
        target.click();
      });
      expect(tooltip()?.textContent).toBe(target === outside ? undefined : description);
    }
    expect(outsideClick).toHaveBeenCalledOnce();
  });

  it("dismisses the focused hint before its enclosing layer and leaves focus in place", async () => {
    const close = vi.fn();
    function Layer() {
      useEscapeLayer(close);
      return createElement(Hint, { text: description });
    }

    await mount(createElement(Layer));
    const hint = trigger();
    await focus(hint);
    await click(hint);
    await press(hint, "Escape");
    expect(tooltip()).toBeNull();
    expect(hint.hasAttribute("aria-describedby")).toBe(false);
    expect(document.activeElement).toBe(hint);
    expect(close).not.toHaveBeenCalled();
    await press(hint, "Escape");
    expect(close).toHaveBeenCalledOnce();
  });

  it("preserves Tip hover and focus without capturing Escape from another control", async () => {
    const otherKey = vi.fn();
    await mount(createElement("div", null,
      createElement(Tip, { text: description, children: createElement("button", null, "With help") }),
      createElement("button", { onKeyDown: otherKey }, "Other control"),
    ));

    const [button, other] = document.querySelectorAll("button");
    await focus(button);
    expect(tooltip()?.textContent).toBe(description);
    await focus(other);
    expect(tooltip()).toBeNull();

    await act(async () => { button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    expect(tooltip()?.textContent).toBe(description);
    expect((await press(other, "Escape")).defaultPrevented).toBe(false);
    expect(otherKey).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(other);
    expect(tooltip()).toBeNull();
  });

  it("fits the full popup into a viewport narrower than 296px on resize", async () => {
    vi.stubGlobal("innerWidth", 320);
    await mount(createElement(Hint, { text: description }));
    vi.spyOn(trigger(), "getBoundingClientRect").mockReturnValue(new DOMRect(306, 30, 12, 12));
    await focus(trigger());
    expect(tooltip()?.style.maxWidth).toBe("280px");

    vi.stubGlobal("innerWidth", 240);
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(tooltip()?.textContent).toBe(description);
    expect(tooltip()?.style.maxWidth).toBe("224px");
    expect(tooltip()?.style.left).toBe("8px");
  });
});
