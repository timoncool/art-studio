import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { HoverPicture } from "../src/components/library/LibraryGrid";
import { LibraryColorFilter } from "../src/components/library/LibraryColorFilter";
import { useLibrarySearch } from "../src/components/library/librarySearch";
import "../src/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("shows a toggleable palette while manual HEX and tolerance are closed", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const onChange = vi.fn();
  const previous = useLibrarySearch.getState().facets;
  const color = { hex: "#ff0000", distance: 48 };
  try {
    useLibrarySearch.setState({ facets: null });
    act(() => root.render(<LibraryColorFilter inline value={undefined} onChange={onChange} />));
    const input = host.querySelector<HTMLInputElement>(".cr-input")!;
    const distance = host.querySelector<HTMLInputElement>('input[type="range"]')!;
    expect(distance.disabled).toBe(true);
    expect(input.value).toBe("");
    act(() => { useLibrarySearch.setState({ facets: {
      total: 2, model: [], operation: [], project: [], favorite: [], disliked: [],
      palette: [{ hex: color.hex, count: 2 }],
    } }); });
    expect(distance.disabled).toBe(false);
    expect(input.value).toBe(color.hex);
    const swatch = host.querySelector<HTMLButtonElement>(".lb-color-swatch")!;
    expect(host.querySelector("details")?.open).toBe(false);
    expect(swatch.closest("details")).toBeNull();
    act(() => swatch.click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith(color);
    act(() => root.render(<LibraryColorFilter inline value={color} onChange={onChange} />));
    expect(swatch.getAttribute("aria-pressed")).toBe("true");
    act(() => swatch.click());
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    act(() => root.render(<LibraryColorFilter inline value={{ hex: "#123456", distance: 10 }} onChange={onChange} />));
    act(() => root.render(<LibraryColorFilter inline value={undefined} onChange={onChange} />));
    expect(input.value).toBe(color.hex);
    expect(distance.value).toBe("48");
  } finally {
    act(() => root.unmount());
    useLibrarySearch.setState({ facets: previous });
  }
});

it("commits a HEX color without discarding keyboard focus", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onChange = vi.fn();
  try {
    act(() => root.render(<LibraryColorFilter inline value={undefined} onChange={onChange} />));
    host.querySelector("details")!.open = true;
    const input = host.querySelector<HTMLInputElement>(".cr-input")!;
    input.focus();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "#CAFE00");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(onChange).toHaveBeenCalledWith({ hex: "#cafe00", distance: 48 });
    expect(document.activeElement).toBe(input);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("stops the current hover animation when motion is reduced", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => media);
  try {
    act(() => root.render(<HoverPicture id="photo" width={100} height={100} thumbWidth={100} />));
    act(() => { host.querySelector("span")!.dispatchEvent(new Event("pointerover", { bubbles: true })); });
    expect(host.querySelectorAll("img")).toHaveLength(2);
    media.matches = true;
    act(() => { media.dispatchEvent(new Event("change")); });
    expect(host.querySelectorAll("img")).toHaveLength(1);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
