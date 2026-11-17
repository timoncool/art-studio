import { createElement, createRef, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, ArtError, type PromptStyle } from "../src/lib/art";
import Picker from "../src/components/create/sections/style/Picker";
import { useStyle } from "../src/components/create/sections/style/store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const style = (id: string, more: Partial<PromptStyle> = {}): PromptStyle => ({ id, name: id.toUpperCase(), prompt: `${id} words`, builtin: false, favorite: false, has_cover: false, ...more });

describe("the style picker", () => {
  let host: HTMLDivElement;
  let root: Root;
  const anchor = createRef<HTMLButtonElement>();

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    useStyle.setState({ chosen: [], list: [style("ink"), style("gold")], phase: "ready", error: null, queuing: false, subject: "" });
    vi.spyOn(art, "styles").mockResolvedValue([style("ink"), style("gold")]);
    act(() => root.render(createElement("div", null, createElement("button", { ref: anchor }), createElement(Picker, { anchor, onClose: () => {} }))));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("shows the refusal when a style cannot be liked, and leaves the star as it was", async () => {
    vi.spyOn(art, "updateStyle").mockRejectedValue(new ArtError("prompts_failed", "The styles file could not be written.", {}));
    const star = document.querySelector<HTMLButtonElement>(".st-side .cr-icon")!;
    await act(async () => { star.click(); });
    expect(document.querySelector(".pf-fault")?.textContent).toContain("The styles file could not be written.");
    expect(star.getAttribute("aria-pressed")).toBe("false");
  });

  it("turns the buttons that make pictures off while the pictures are being queued", () => {
    const buttons = () => [...document.querySelectorAll<HTMLButtonElement>(".st-acts button")].filter((one) => one.textContent?.startsWith("Make "));
    expect(buttons()).toHaveLength(2);
    act(() => useStyle.setState({ queuing: true }));
    expect(buttons().every((one) => one.disabled)).toBe(true);
  });

  it("says no style is liked yet and gives the filters back by a button", () => {
    const liked = [...document.querySelectorAll<HTMLButtonElement>(".st-bar button")].find((one) => one.textContent?.includes("Liked"))!;
    act(() => liked.click());
    expect(document.querySelectorAll(".st-card")).toHaveLength(0);
    const empty = document.querySelector(".st-pop p.st-muted")!;
    expect(empty.textContent).toContain("No style is liked yet");
    expect(empty.textContent).not.toContain("\"\"");
    const reset = empty.querySelector("button")!;
    expect(reset.textContent).toBe("Reset the filters");
    act(() => reset.click());
    expect(document.querySelectorAll(".st-card")).toHaveLength(2);
    expect(liked.getAttribute("aria-pressed")).toBe("false");
  });

  it("quotes the search when the search empties the list, and the reset clears it", () => {
    const search = document.querySelector<HTMLInputElement>(".st-search input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "zzz");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const empty = document.querySelector(".st-pop p.st-muted")!;
    expect(empty.textContent).toContain("No style matches \"zzz\"");
    act(() => empty.querySelector("button")!.click());
    expect(search.value).toBe("");
    expect(document.querySelectorAll(".st-card")).toHaveLength(2);
  });

  it("saves the styles as a file in the format asked for", async () => {
    vi.spyOn(art, "exportStyles").mockResolvedValue({ format: "json", count: 2, text: "[]" });
    const url = vi.fn(() => "blob:styles");
    Object.assign(URL, { createObjectURL: url, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const button = [...document.querySelectorAll<HTMLButtonElement>(".st-acts button")].find((one) => one.textContent?.includes("Export json"))!;
    await act(async () => { button.click(); });
    expect(art.exportStyles).toHaveBeenCalledWith("json");
    expect(url).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
  });
});
