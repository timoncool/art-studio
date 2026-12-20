import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { pageZoom } from "../../lib/uiScale";
import type { WorkSummary } from "../../lib/art";

export function dayKeyOf(createdAt: number): string {
  const date = new Date(createdAt > 1e12 ? createdAt : createdAt * 1000);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

type Entry = { work: WorkSummary; date: number; key: string; stackControls: boolean; stackIndex: boolean };
type Row = { start: number; top: number; heading: number; height: number };

function rowAt(rows: Row[], offset: number) {
  let low = 0, high = rows.length;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (rows[mid].top <= offset) low = mid;
    else high = mid;
  }
  return low;
}

export function useGalleryWindow(
  ref: RefObject<HTMLDivElement | null>, entries: Entry[], size: number, square: boolean,
  dates: boolean, score: boolean, filter: unknown,
) {
  const enabled = entries.length > 128;
  const [metrics, setMetrics] = useState({ width: 0, gap: 0 });
  const [range, setRange] = useState({ first: 0, last: 1, shift: 0 });
  const layout = useMemo(() => {
    if (!enabled) return null;
    const { width, gap } = metrics;
    const columns = Math.max(1, Math.floor((width + gap) / (size + gap)));
    const tile = Math.min(width || size, size);
    const rows: Row[] = [];
    let top = 0, day = "", height = 0, count = 0;
    for (let index = 0; index < entries.length; index++) {
      const { work, date, stackControls, stackIndex } = entries[index];
      const current = dates && date > 0 ? dayKeyOf(date) : "";
      const heading = current !== "" && current !== day;
      if (!count || count === columns || heading) {
        if (count) top += height + gap;
        rows.push({ start: index, top, heading: heading ? (index ? 31 : 21) : 0, height: 0 });
        count = height = 0;
      }
      day = current;
      const image = square || !work.width ? tile : tile * work.height / work.width;
      // Collapsed covers replace the normal caption. Never charge every
      // unrelated row for stack controls when grouping is enabled.
      const action = stackControls ? (tile < 150 ? 68 : tile < 240 ? 44 : 36) : 0;
      const details = 26 + (tile < 96 ? 17 : 0) + (score ? 34 : 0);
      const caption = stackControls && !stackIndex ? action
        : details + action + (stackIndex ? (tile < 96 ? 39 : 21) : 0);
      height = Math.max(height, Math.ceil(image) + caption);
      const row = rows[rows.length - 1];
      row.height = height;
      if (heading) top += row.heading + gap;
      count++;
    }
    const total = top + height;
    // Even a single column of large previews must fit the browser's scroll range.
    const physical = Math.min(total, 12_000_000);
    return { rows, columns, physical, scale: total / physical };
  }, [enabled, entries, metrics, size, square, dates, score]);

  useLayoutEffect(() => {
    const grid = ref.current;
    const screen = grid?.closest<HTMLElement>(".lb-screen");
    if (!grid || !screen || !enabled) return;
    const measure = () => {
      const width = grid.clientWidth;
      const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
      setMetrics(old => old.width === width && old.gap === gap ? old : { width, gap });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [ref, enabled]);

  useLayoutEffect(() => {
    const screen = ref.current?.closest<HTMLElement>(".lb-screen");
    if (screen) screen.scrollTop = 0;
  }, [ref, filter]);

  useLayoutEffect(() => {
    const grid = ref.current;
    const screen = grid?.closest<HTMLElement>(".lb-screen");
    if (!grid || !screen || !layout) return;
    const update = () => {
      const offset = (screen.getBoundingClientRect().top - grid.getBoundingClientRect().top) / pageZoom();
      const viewport = screen.clientHeight;
      const travel = Math.max(1, layout.physical - viewport);
      const position = Math.min(travel, Math.max(0, offset));
      const shift = position / travel * (layout.physical * (layout.scale - 1));
      const top = position + shift;
      const first = Math.max(0, rowAt(layout.rows, top) - 2);
      const last = Math.min(layout.rows.length, rowAt(layout.rows, top + screen.clientHeight) + 3);
      setRange(old => old.first === first && old.last === last && old.shift === shift ? old : { first, last, shift });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(screen);
    screen.addEventListener("scroll", update);
    return () => { observer.disconnect(); screen.removeEventListener("scroll", update); };
  }, [ref, layout]);

  if (!layout) return { start: 0, mounted: entries };
  const { rows, physical, scale } = layout;
  const first = Math.min(range.first, rows.length - 1);
  const start = rows[first].start;
  const mounted = entries.slice(start, rows[range.last]?.start);
  const tracks = rows.slice(first, range.last).map(({ heading, height }) =>
    (heading ? `${heading}px ` : "") + `minmax(${height}px, max-content)`);
  const reveal = (index: number) => {
    const grid = ref.current;
    const screen = grid?.closest<HTMLElement>(".lb-screen");
    if (!grid || !screen) return;
    const current = rows.findLastIndex(item => item.start <= index);
    if (current < 0) return;
    const row = rows[current];
    screen.scrollTop += (grid.getBoundingClientRect().top - screen.getBoundingClientRect().top) / pageZoom() + row.top / scale;
    setRange({ first: Math.max(0, current - 2), last: Math.min(rows.length, current + 4), shift: row.top - row.top / scale });
  };
  return {
    start, mounted, reveal,
    vertical: (index: number, direction: 1 | -1) => {
      const current = rows.findLastIndex(row => row.start <= index);
      const next = current + direction;
      if (next < 0) return -1;
      if (next >= rows.length) return entries.length;
      const column = index - rows[current].start;
      return Math.min(rows[next].start + column, (rows[next + 1]?.start ?? entries.length) - 1);
    },
    style: {
      gridTemplateRows: tracks.join(" "), gridTemplateColumns: `repeat(${layout.columns}, min(100%, var(--lb-tile-size)))`,
      height: physical, paddingTop: Math.max(0, rows[first].top - range.shift), alignContent: "start", overflowAnchor: "none",
    },
  };
}
