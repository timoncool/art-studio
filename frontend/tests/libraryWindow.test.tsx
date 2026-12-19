import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { NO_SELECTION } from "../src/components/create/feedLogic";
import LibraryGrid from "../src/components/library/LibraryGrid";
import type { WorkSummary } from "../src/lib/art";

it("windows 100k mixed works across scrolling, resizing and replacement filters", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  host.className = "lb-screen";
  document.body.append(host);
  const root = createRoot(host);
  const gridRef = createRef<HTMLDivElement>();
  const works: WorkSummary[] = Array.from({ length: 100_000 }, (_, i) => ({
    id: String(i), prompt: "test", width: 800, height: i % 2 ? 1200 : 600, seed: i,
    model: "test", operation: "create", created_at: 1700000000 - i * 60,
    parent: null, task: null, favorite: false, disliked: false,
  }));
  const onSelection = vi.fn();
  const render = (items: WorkSummary[], filter: string) => act(() => {
    root.render(<LibraryGrid works={items} gridRef={gridRef} size={192} aspect="natural"
      groupByDate thumbWidth={384} selection={NO_SELECTION} locale="en" filter={filter}
      titleOf={work => work.id} pickLabel={title => title} onOpen={vi.fn()}
      onSelection={onSelection} onFirstUp={vi.fn()} />);
  });
  const ids = () => {
    const tiles = Array.from(host.querySelectorAll<HTMLButtonElement>(".lb-tile"));
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.length).toBeLessThan(64);
    return tiles.map(tile => Number(tile.dataset.workId));
  };
  const scroll = (top: number) => act(() => {
    host.scrollTop = top;
    host.dispatchEvent(new Event("scroll"));
  });
  try {
    Object.defineProperty(host, "clientHeight", { value: 600 });
    render(works, "all");
    const grid = gridRef.current!;
    let width = 810;
    Object.defineProperty(grid, "clientWidth", { get: () => width });
    grid.getBoundingClientRect = () => new DOMRect(0, -host.scrollTop, width, parseFloat(grid.style.height));
    const resize = () => act(() => { window.dispatchEvent(new Event("resize")); });
    resize();
    expect(ids()[0]).toBe(0);
    const height = () => parseFloat(grid.style.height);
    const selectAll = () => {
      act(() => { grid.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true })); });
      return onSelection.mock.lastCall![0].cells as string[];
    };
    const wide = height();
    scroll(wide / 2);
    expect(ids()).toContain(50_000);
    expect(selectAll()).toHaveLength(100_000);
    const retained = grid.querySelector('[data-work-id="50000"]');
    scroll(wide / 2 + 1);
    expect(grid.querySelector('[data-work-id="50000"]')).toBe(retained);
    scroll(wide - 600);
    expect(ids().at(-1)).toBe(99_999);
    width = 420;
    resize();
    expect(height()).toBeGreaterThan(wide);
    scroll(height() - 600);
    expect(ids().at(-1)).toBe(99_999);
    render(works.slice(100, 1100), "filtered");
    expect(host.scrollTop).toBe(0);
    expect(ids()[0]).toBe(100);
    expect(ids().every(id => id >= 100 && id < 1100)).toBe(true);
    expect(selectAll()).toEqual(works.slice(100, 1100).map(work => work.id));
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
}, 15000);
