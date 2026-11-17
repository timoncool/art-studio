import { createElement, createRef, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, type PromptStyle } from "../src/lib/art";
import { useAway, useUnsavedDraft } from "../src/components/create/prompt/useAway";
import { useWildcards } from "../src/components/create/prompt/wildcards";
import Editor from "../src/components/create/sections/style/Editor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const anchor = createRef<HTMLButtonElement>();

function Panel({ onClose, dirty, name = "test-pop", from = anchor }: { onClose: () => void; dirty: boolean; name?: string; from?: typeof anchor }) {
  useUnsavedDraft(`.${name}`, dirty);
  useAway(from, `.${name}`, onClose);
  return createElement("div", { className: name }, createElement("input", { className: `${name}-inside` }));
}

describe("two panels open at once", () => {
  it("lets the panel without a draft close while the other keeps its draft", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const other = createRef<HTMLButtonElement>();
    const keep = vi.fn();
    const close = vi.fn();
    act(() => root.render(createElement("div", null,
      createElement("button", { ref: anchor }),
      createElement("button", { ref: other }),
      createElement("input", { className: "elsewhere" }),
      createElement(Panel, { onClose: keep, dirty: true, name: "drafted" }),
      createElement(Panel, { onClose: close, dirty: false, name: "plain", from: other }))));
    act(() => { document.querySelector(".plain-inside")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(close).toHaveBeenCalledTimes(1);
    act(() => { document.querySelector(".elsewhere")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(close).toHaveBeenCalledTimes(2);
    expect(keep).not.toHaveBeenCalled();
    act(() => root.unmount());
    host.remove();
  });
});

describe("what closes a panel", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onClose = vi.fn();
  const show = (dirty: boolean) => act(() => root.render(createElement("div", null,
    createElement("button", { ref: anchor }),
    createElement("input", { className: "elsewhere" }),
    createElement(Panel, { onClose, dirty }))));
  const escape = (selector: string) => act(() => {
    document.querySelector(selector)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });

  beforeEach(() => {
    onClose.mockReset();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("closes on Escape pressed inside the panel and on a press outside it", () => {
    show(false);
    escape(".test-pop-inside");
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => { document.querySelector(".elsewhere")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("leaves an Escape pressed elsewhere, or already taken, to its owner", () => {
    show(false);
    escape(".elsewhere");
    expect(onClose).not.toHaveBeenCalled();
    const taken = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    taken.preventDefault();
    act(() => { document.querySelector(".test-pop-inside")!.dispatchEvent(taken); });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps the panel open while it holds an unsaved draft", () => {
    show(true);
    escape(".test-pop-inside");
    act(() => { document.querySelector(".elsewhere")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(onClose).not.toHaveBeenCalled();
    show(false);
    escape(".test-pop-inside");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("the lists editor draft", () => {
  it("survives closing the panel and is dropped once it is saved or untouched", () => {
    useWildcards.setState({ open: true, editing: "", draft: { name: "animal", text: "cat" }, saved: { name: "", text: "" } });
    useWildcards.getState().setOpen(false);
    expect(useWildcards.getState()).toMatchObject({ open: false, editing: "", draft: { name: "animal", text: "cat" } });
    useWildcards.setState({ saved: { name: "animal", text: "cat" } });
    useWildcards.getState().setOpen(false);
    expect(useWildcards.getState().editing).toBeNull();
  });
});

describe("deleting an own style", () => {
  let host: HTMLDivElement;
  let root: Root;
  const own: PromptStyle = { id: "ink", name: "Ink wash", prompt: "ink {prompt}", builtin: false, favorite: true, has_cover: true };

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    vi.spyOn(art, "deleteStyle").mockResolvedValue(undefined as never);
    vi.spyOn(art, "styles").mockResolvedValue([]);
    act(() => root.render(createElement(Editor, { style: own, onDone: () => {} })));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  const danger = () => document.querySelector<HTMLButtonElement>(".st-danger")!;

  it("asks with the name and what is lost, and deletes nothing before the answer", async () => {
    act(() => { danger().click(); });
    const dialog = document.querySelector("[role=alertdialog]")!;
    expect(dialog.textContent).toContain("Ink wash");
    expect(dialog.textContent).toContain("cannot be undone");
    expect(art.deleteStyle).not.toHaveBeenCalled();
    const cancel = [...dialog.querySelectorAll("button")].find((one) => one.textContent === "Cancel")!;
    act(() => { cancel.click(); });
    expect(document.querySelector("[role=alertdialog]")).toBeNull();
    expect(art.deleteStyle).not.toHaveBeenCalled();
  });

  it("takes Escape for the dialog and leaves the style alone", () => {
    act(() => { danger().click(); });
    const confirm = [...document.querySelectorAll("[role=alertdialog] button")].find((one) => one.textContent === "Delete the style")!;
    act(() => { confirm.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(document.querySelector("[role=alertdialog]")).toBeNull();
    expect(art.deleteStyle).not.toHaveBeenCalled();
  });

  it("deletes after the confirmation", async () => {
    act(() => { danger().click(); });
    const confirm = [...document.querySelectorAll("[role=alertdialog] button")].find((one) => one.textContent === "Delete the style")!;
    await act(async () => { confirm.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(art.deleteStyle).toHaveBeenCalledWith("ink");
  });
});
