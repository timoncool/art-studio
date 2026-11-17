import { createElement, createRef, useState, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PromptField from "../src/components/create/prompt/PromptField";
import { editText } from "../src/components/create/prompt/edit";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("PromptField as a combobox", () => {
  let host: HTMLDivElement;
  let root: Root;
  const box = createRef<HTMLTextAreaElement>();

  const Harness = () => {
    const [value, setValue] = useState("");
    return createElement(PromptField, { boxRef: box, value, onChange: setValue, placeholder: "Prompt", wildcards: ["colors", "coffee"] });
  };

  beforeEach(() => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("[]")));
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(createElement(Harness)));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = "";
  });

  const type = (text: string) => {
    const field = box.current!;
    act(() => {
      field.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(field, text);
      field.setSelectionRange(text.length, text.length);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const press = (key: string) => act(() => { box.current!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });

  it("is a combobox that owns the listbox, and names the highlighted option", () => {
    expect(box.current!.getAttribute("role")).toBe("combobox");
    expect(box.current!.getAttribute("aria-expanded")).toBe("false");
    type("a cat __co");
    expect(box.current!.getAttribute("aria-expanded")).toBe("true");
    const list = document.getElementById(box.current!.getAttribute("aria-controls")!)!;
    expect(list.getAttribute("role")).toBe("listbox");
    const options = [...list.querySelectorAll("[role=option]")];
    expect(options.map((option) => option.textContent)).toEqual(["__colors__list", "__coffee__list"].map((text) => text.replace("list", "create.prompt.kindWildcard")));
    expect(box.current!.getAttribute("aria-activedescendant")).toBe(options[0].id);
    expect(options[0].getAttribute("aria-selected")).toBe("true");
  });

  it("flashes for a shown replacement (dice, clear, guide) but not for typing or a plain edit", () => {
    const original = document.execCommand;
    document.execCommand = (_command: string, _ui?: boolean, text?: string) => {
      const field = box.current!;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(field, text ?? "");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    };
    try {
      type("typed by hand");
      expect(host.querySelector(".pf")!.classList.contains("lit")).toBe(false);
      act(() => { editText(box.current, 0, 13, "a plain edit", false); });
      expect(host.querySelector(".pf")!.classList.contains("lit")).toBe(false);
      act(() => { editText(box.current, 0, 12, "from the dice", true); });
      expect(host.querySelector(".pf")!.classList.contains("lit")).toBe(true);
      expect(box.current!.value).toBe("from the dice");
    } finally {
      document.execCommand = original;
    }
  });

  it("refuses without changing anything when the browser refuses the command", () => {
    const original = document.execCommand;
    document.execCommand = () => false;
    try {
      type("kept");
      expect(editText(box.current, 0, 4, "lost", true)).toBe(false);
      expect(box.current!.value).toBe("kept");
    } finally {
      document.execCommand = original;
    }
  });

  it("moves the active option with the arrow keys and closes on Escape", () => {
    type("__co");
    press("ArrowDown");
    const list = document.getElementById(box.current!.getAttribute("aria-controls")!)!;
    const options = [...list.querySelectorAll("[role=option]")];
    expect(box.current!.getAttribute("aria-activedescendant")).toBe(options[1].id);
    expect(options[1].getAttribute("aria-selected")).toBe("true");
    press("Escape");
    expect(box.current!.getAttribute("aria-expanded")).toBe("false");
    expect(box.current!.hasAttribute("aria-activedescendant")).toBe(false);
  });
});
