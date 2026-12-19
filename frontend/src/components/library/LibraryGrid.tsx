import { Fragment, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { art, type WorkSummary } from "../../lib/art";
import { interceptEscape } from "../../lib/escape";
import { pageZoom } from "../../lib/uiScale";
import { extendTo, NO_SELECTION, pick, selectAll, toggle, type Selection } from "../create/feedLogic";
import { defaultWorkFormat, exportUrl } from "../../lib/workExport";
import { Check, Star, ArchiveX, Undo2, Download } from "lucide-react";
import { useGalleryPeek } from "../create/GalleryPeek";
import { useLibraryBatch } from "./librarySearch";
import LibraryGrouped from "./LibraryGrouped";
import { exactPromptStacks } from "./libraryGrouping";

import { dayKeyOf, useGalleryWindow } from "./useGalleryWindow";

type StackKey = `library.stacks.${"toggle" | "expand" | "disband"}`;
const SCORE_LABELS = { visual_score: "semanticReview.score", score: "libraryReview.score", quality_score: "detector.quality" } as const;
type StackView = "expanded" | "disbanded";

type LibraryGridProps = {
  works: WorkSummary[];
  gridRef: RefObject<HTMLDivElement | null>;
  size: number;
  aspect: "square" | "natural";
  thumbWidth: number;
  selection: Selection;
  onSelection: (selection: Selection) => void;
  onOpen: (id: string, button: HTMLButtonElement) => void;
  titleOf: (work: WorkSummary) => string;
  pickLabel: (title: string) => string;
  locale: string;
  filter?: unknown;
  added?: { id: string } | null;
  blurMature?: boolean;
  groupByDate?: boolean;
  scoreField?: "visual_score" | "score" | "quality_score";
  onFirstUp: () => void;
};

function dateHeadingOf(createdAt: number, locale: string): string {
  const date = new Date(createdAt > 1e12 ? createdAt : createdAt * 1000);
  const now = new Date();
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000);
  if (diffDays === 0 || diffDays === -1) {
    const label = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(diffDays, "day");
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  }).format(date);
}

type Point = { x: number; y: number };
type MarqueeSnapshot = { style: CSSProperties | null; hits: string[] };
type MarqueeDrag = {
  pointerId: number;
  origin: Point;
  start: Point;
  pointer: Point;
  moved: boolean;
  frame: number;
  snapshot: MarqueeSnapshot | null;
};

function intersect(a: DOMRect, b: DOMRect) {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  return right > left && bottom > top ? new DOMRect(left, top, right - left, bottom - top) : null;
}

function subtract(rect: DOMRect, panel: DOMRect) {
  const cut = intersect(rect, panel);
  if (!cut) return [rect];
  return [
    new DOMRect(rect.left, rect.top, rect.width, cut.top - rect.top),
    new DOMRect(rect.left, cut.bottom, rect.width, rect.bottom - cut.bottom),
    new DOMRect(rect.left, cut.top, cut.left - rect.left, cut.height),
    new DOMRect(cut.right, cut.top, rect.right - cut.right, cut.height),
  ].filter(({ width, height }) => width > 0 && height > 0);
}

function measureMarquee(surface: HTMLDivElement, { origin, pointer }: MarqueeDrag, zoom: number): MarqueeSnapshot {
  const rect = surface.getBoundingClientRect();
  const viewport = surface.ownerDocument.documentElement;
  const anchorX = rect.left + origin.x * zoom;
  const anchorY = rect.top + origin.y * zoom;
  const startX = Math.min(anchorX, pointer.x);
  const startY = Math.min(anchorY, pointer.y);
  let left = Math.max(0, rect.left, startX);
  let top = Math.max(0, rect.top, startY);
  let right = Math.min(viewport.clientWidth, rect.right, Math.max(startX + zoom, anchorX, pointer.x));
  let bottom = Math.min(viewport.clientHeight, rect.bottom, Math.max(startY + zoom, anchorY, pointer.y));
  const screen = surface.closest<HTMLElement>(".lb-screen");
  if (screen) {
    const screenRect = screen.getBoundingClientRect();
    const screenLeft = screenRect.left + screen.clientLeft * zoom;
    const screenTop = screenRect.top + screen.clientTop * zoom;
    left = Math.max(left, screenLeft);
    top = Math.max(top, screenTop);
    right = Math.min(right, screenLeft + screen.clientWidth * zoom);
    bottom = Math.min(bottom, screenTop + screen.clientHeight * zoom);
  }
  if (right <= left || bottom <= top) return { style: null, hits: [] };

  const bounds = new DOMRect(left, top, right - left, bottom - top);
  let exposed = [bounds];
  for (const panel of [screen?.querySelector(".lb-batch"), surface.ownerDocument.querySelector(".qu-panel")]) {
    if (!panel) continue;
    const panelRect = panel.getBoundingClientRect();
    exposed = exposed.flatMap((region) => subtract(region, panelRect));
  }
  if (exposed.length === 0) return { style: null, hits: [] };

  const style: CSSProperties = {
    left: (bounds.left - rect.left) / zoom,
    top: (bounds.top - rect.top) / zoom,
    width: bounds.width / zoom,
    height: bounds.height / zoom,
  };
  if (exposed[0] !== bounds) {
    // Each disjoint rectangle returns to the same point so the connecting edges cancel.
    const path = exposed.map((region) => {
      const x1 = `${(region.left - left) / zoom}px`;
      const y1 = `${(region.top - top) / zoom}px`;
      const x2 = `${(region.right - left) / zoom}px`;
      const y2 = `${(region.bottom - top) / zoom}px`;
      return `${x1} ${y1}, ${x2} ${y1}, ${x2} ${y2}, ${x1} ${y2}, ${x1} ${y1}, 0 0`;
    });
    style.clipPath = `polygon(evenodd, 0 0, ${path.join(", ")})`;
  }
  const hits: string[] = [];
  for (const tile of surface.querySelectorAll<HTMLButtonElement>(".lb-tile")) {
    const id = tile.dataset.workId ?? tile.dataset.stackRepresentative;
    if (id === undefined) continue;
    const tileRect = tile.getBoundingClientRect();
    if (exposed.some((region) => intersect(region, tileRect))) hits.push(id);
  }
  return { style, hits };
}

function updatePointer(event: PointerEvent<HTMLDivElement>, current: MarqueeDrag, zoom: number) {
  current.pointer = { x: event.clientX, y: event.clientY };
  current.moved ||= Math.max(Math.abs(event.clientX - current.start.x), Math.abs(event.clientY - current.start.y)) >= 4 * zoom;
}

function columnCount(grid: HTMLDivElement) {
  const cells = Array.from(grid.children);
  const first = cells[0]?.getBoundingClientRect();
  if (!first?.width) return 1;
  const nextRow = cells.findIndex((cell) => Math.abs(cell.getBoundingClientRect().top - first.top) > 1);
  return nextRow < 0 ? cells.length : nextRow;
}

export function HoverPicture({id,width,height,thumbWidth}: {id:string; width:number; height:number; thumbWidth:number}) {
  const [play, setPlay] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const stop = useCallback(() => { setPlay(false); setLoaded(false); }, []);
  useLayoutEffect(() => {
    if (!play) return;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const update = () => { if (motion?.matches) stop(); };
    motion?.addEventListener?.("change", update);
    return () => motion?.removeEventListener?.("change", update);
  }, [play, stop]);
  return <span style={{display:"block",position:"relative"}} onPointerEnter={event => {
    if (event.pointerType !== "touch" && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) setPlay(true);
  }} onPointerLeave={stop} onPointerCancel={stop}>
    <img src={art.thumbUrl(id, thumbWidth)} width={width} height={height} alt="" loading="lazy" style={loaded ? {opacity:0} : undefined} />
    {play && <img src={art.progressUrl(id)} width={width} height={height} alt="" onLoad={() => setLoaded(true)} onError={stop}
      style={{position:"absolute", inset:0, pointerEvents:"none", opacity:loaded ? 1 : 0}} />}
  </span>;
}

export default function LibraryGrid({
  works, gridRef, size, aspect, thumbWidth, selection, onSelection, onOpen, titleOf, pickLabel, locale, added, filter, groupByDate = false, scoreField, onFirstUp, blurMature = false,
}: LibraryGridProps) {
  const { preview, events, describedBy } = useGalleryPeek(selection.cells.length > 0);
  const batchBusy = useLibraryBatch(state => state.busy);
  const { t: translate } = useTranslation();
  const downloadFormat = defaultWorkFormat();
  const downloadLabel = translate("create.cell.download");
  const t = translate as typeof translate & ((key: StackKey, options: {
    defaultValue: string; count?: number; number?: string;
  }) => string);
  const dimensions = useId();
  const order = useMemo(() => works.map(({ id }) => id), [works]);
  const selected = useMemo(() => new Set(selection.cells), [selection.cells]);
  const hasSelection = useMemo(() => selected.size > 0 && order.some((id) => selected.has(id)), [order, selected]);
  const [grouped, setGrouped] = useState(false);
  const [stackViews, setStackViews] = useState(new Map<string, StackView>());
  const stacks = useMemo(() => grouped ? exactPromptStacks(works) : [], [grouped, works]);
  const stackSelection = grouped ? selected : null;
  const { representatives, collapsedStacks, collapsedMembers, visible } = useMemo(() => {
    const representatives = new Map(stacks
      .filter(({ id }) => stackViews.get(id) !== "disbanded")
      .map((stack) => [stack.representative.id, stack]));
    const collapsedStacks = new Map<string, string>();
    const collapsedMembers = new Map<string, string>();
    for (const stack of representatives.values()) {
      if (stackViews.get(stack.id) === "expanded" || stack.workIds.some((id) => stackSelection?.has(id))) continue;
      collapsedStacks.set(stack.representative.id, stack.id);
      for (const id of stack.workIds.slice(1)) collapsedMembers.set(id, stack.representative.id);
    }
    const visible = works.filter(({ id }) => !collapsedMembers.has(id))
      .map((work) => ({ work, key: collapsedStacks.get(work.id) ?? `work:${work.id}` }));
    return { representatives, collapsedStacks, collapsedMembers, visible };
  }, [stacks, stackViews, works, stackSelection]);
  if (stackViews.size > 0) {
    const candidates = new Set(stacks.map(({ id }) => id));
    const currentViews = [...stackViews].filter(([id]) => candidates.has(id));
    if (currentViews.length !== stackViews.size) setStackViews(new Map(currentViews));
  }
  const { mounted, start, style, columns: virtualColumns, reveal } = useGalleryWindow(
    gridRef, visible, size, aspect === "square", groupByDate, !!scoreField, grouped, filter,
  );
  const [focused, setFocused] = useState<string | null>(null);
  const focusedControl = useRef<{ cell: HTMLDivElement; element: Element } | null>(null);
  const previousOrder = useRef(order);
  const pointerStart = useRef<{ from: string | null; ctrl: boolean } | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const drag = useRef<MarqueeDrag | null>(null);
  const [marquee, setMarquee] = useState<{ drag: MarqueeDrag; snapshot: MarqueeSnapshot } | null>(null);
  const requestedFocus = useRef<{ id: string; options?: FocusOptions } | null>(null);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const active = mounted.find(({ key }) => key === focused) ?? mounted[0];
  const number = new Intl.NumberFormat(locale);

  useLayoutEffect(() => {
    if (added) requestedFocus.current = added;
  }, [added]);

  useLayoutEffect(() => {
    const before = previousOrder.current;
    previousOrder.current = order;
    const requested = requestedFocus.current;
    requestedFocus.current = null;
    const control = focusedControl.current;
    const grid = gridRef.current;
    if (!grid) return;
    const lostFocus = control !== null && !control.element.isConnected
      && grid.ownerDocument.activeElement === grid.ownerDocument.body;
    const id = requested?.id ?? (lostFocus ? control.cell.dataset.gridWork : undefined);
    if (id === undefined) return;
    if (lostFocus) focusedControl.current = null;
    if (order.length === 0) {
      toggleButton.current?.focus();
      return;
    }

    let destination = id;
    if (!order.includes(id)) {
      const index = before.indexOf(id);
      const loaded = new Set(order);
      destination = order[Math.max(0, Math.min(index, order.length - 1))];
      for (let distance = 1; distance < before.length; distance += 1) {
        const next = before[index + distance];
        const previous = before[index - distance];
        const sibling = loaded.has(next) ? next : previous;
        if (!loaded.has(sibling)) continue;
        destination = sibling;
        break;
      }
    }
    const representative = collapsedMembers.get(destination) ?? destination;
    const tile = Array.from(grid.querySelectorAll<HTMLButtonElement>(".lb-tile"))
      .find((button) => button.dataset.workId === destination || button.dataset.stackRepresentative === representative);
    if (!tile && reveal && (requested || !order.includes(id))) {
      const index = visible.findIndex(({ work }) => work.id === representative);
      if (index !== -1 && (index < start || index >= start + mounted.length)) {
        requestedFocus.current = { id: destination, options: requested?.options };
        reveal(index);
      }
      return;
    }
    if (requested?.options) tile?.focus(requested.options);
    else tile?.focus();
  });

  const endMarquee = useCallback((surface: HTMLDivElement, current: MarqueeDrag) => {
    drag.current = null;
    window.cancelAnimationFrame(current.frame);
    setMarquee(null);
    if (surface.hasPointerCapture(current.pointerId)) surface.releasePointerCapture(current.pointerId);
  }, []);

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const stopIntercepting = interceptEscape((event) => {
      const current = drag.current;
      if (!current || event.isComposing) return false;
      endMarquee(surface, current);
      return true;
    });
    return () => {
      stopIntercepting();
      if (drag.current) window.cancelAnimationFrame(drag.current.frame);
      drag.current = null;
    };
  }, [endMarquee]);

  function showMarquee(surface: HTMLDivElement, current: MarqueeDrag, zoom: number) {
    if (!current.moved) return;
    const snapshot = measureMarquee(surface, current, zoom);
    const { style, hits } = snapshot;
    const previous = current.snapshot;
    if (previous && previous.style?.left === style?.left && previous.style?.top === style?.top
      && previous.style?.width === style?.width && previous.style?.height === style?.height
      && previous.style?.clipPath === style?.clipPath && previous.hits.length === hits.length
      && previous.hits.every((id, index) => id === hits[index])) return;
    current.snapshot = snapshot;
    setMarquee({ drag: current, snapshot });
  }

  function startMarquee(event: PointerEvent<HTMLDivElement>) {
    const surface = event.currentTarget;
    if ((event.target !== surface && event.target !== gridRef.current)
      || event.button !== 0 || !event.isPrimary || event.pointerType === "touch" || drag.current) return;
    event.preventDefault();
    pointerStart.current = null;
    surface.setPointerCapture(event.pointerId);
    const { left, top } = surface.getBoundingClientRect();
    const zoom = pageZoom();
    const start = { x: event.clientX, y: event.clientY };
    // Sticky elements can move without resizing or emitting a scroll event.
    const redraw = () => {
      showMarquee(surface, current, pageZoom());
      current.frame = window.requestAnimationFrame(redraw);
    };
    const current: MarqueeDrag = {
      pointerId: event.pointerId,
      origin: { x: (start.x - left) / zoom, y: (start.y - top) / zoom },
      start,
      pointer: start,
      moved: false,
      frame: window.requestAnimationFrame(redraw),
      snapshot: null,
    };
    drag.current = current;
  }

  function finishMarquee(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const current = drag.current;
    if (current?.pointerId !== event.pointerId) return;
    const surface = event.currentTarget;
    endMarquee(surface, current);
    if (!commit) return;

    const zoom = pageZoom();
    const newPosition = current.pointer.x !== event.clientX || current.pointer.y !== event.clientY;
    updatePointer(event, current, zoom);
    if (!current.moved) return;
    // React's committed snapshot may lag behind the last measured frame.
    const shown = marquee?.drag === current ? marquee.snapshot : null;
    const snapshot = newPosition ? measureMarquee(surface, current, zoom) : shown;
    if (!snapshot) return;
    const visibleIds = new Set(visible.map(({ work }) => work.id));
    const next = selectAll(snapshot.hits.filter((id) => visibleIds.has(id)));
    if (next.anchor !== null) requestedFocus.current = { id: next.anchor, options: { preventScroll: true } };
    onSelection(next);
  }

  function changeStack(id: string, representative: string, view: StackView) {
    requestedFocus.current = { id: representative };
    setStackViews((current) => new Map(current).set(id, view));
  }

  function onCellFocus(event: FocusEvent<HTMLDivElement>, key: string) {
    focusedControl.current = { cell: event.currentTarget, element: event.target };
    setFocused(key);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey) return;
    const target = event.target;
    const ctrl = event.ctrlKey || event.metaKey;
    let action: (() => void) | undefined;
    if (ctrl && event.key.toLowerCase() === "a" && order.length > 0) action = () => onSelection(selectAll(order));
    else if (event.key === "Escape" && hasSelection) action = () => onSelection(NO_SELECTION);
    else if (target instanceof HTMLButtonElement && target.classList.contains("lb-tile") && !ctrl) {
      const id = target.dataset.workId;
      if (event.key === " ") {
        if (id !== undefined) {
          if (!event.repeat) action = () => onSelection(toggle(selection, order, id));
          else action = () => undefined;
        }
      } else {
        const grid = event.currentTarget;
        const tiles = Array.from(grid.querySelectorAll<HTMLButtonElement>(".lb-tile"));
        const index = start + tiles.indexOf(target);
        const vertical = event.key === "ArrowDown" || event.key === "ArrowUp";
        const columns = vertical ? virtualColumns ?? columnCount(grid) : 1;
        let next: number | undefined;
        switch (event.key) {
          case "ArrowRight": next = index + 1; break;
          case "ArrowLeft": next = index - 1; break;
          case "ArrowDown": next = index + columns; break;
          case "ArrowUp":
            if (index < columns && !event.shiftKey) action = onFirstUp;
            else next = index - columns;
            break;
        }
        if (next !== undefined) {
          const indexToFocus = next;
          const destination = tiles[next - start];
          const destinationId = visible[next]?.work.id;
          action = () => {
            if (destinationId === undefined) return;
            if (event.shiftKey && id !== undefined && destinationId !== undefined) {
              onSelection(extendTo(selection, order, id, destinationId));
            }
            if (destination) destination.focus();
            else {
              requestedFocus.current = { id: destinationId };
              reveal?.(indexToFocus);
            }
          };
        }
      }
    }
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  }

  const gallery = (
    <div className="lb-grid" role="list" ref={gridRef} data-aspect={aspect} data-has-selection={hasSelection}
      style={{ ...style, "--lb-tile-size": `${size}px` } as CSSProperties} onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) focusedControl.current = null;
      }}>
      {mounted.map(({ work, key }, offset) => {
        const index = start + offset;
        const day = groupByDate && work.created_at > 0 ? dayKeyOf(work.created_at) : null;
        const prev = index > 0 ? visible[index - 1].work : null;
        const prevDay = prev && groupByDate && prev.created_at > 0 ? dayKeyOf(prev.created_at) : null;
        const showDay = day !== null && day !== prevDay;
          const { id } = work;
          const title = titleOf(work);
          const score = scoreField && work[scoreField];
          const dimensionId = `${dimensions}-${encodeURIComponent(id)}`;
          const checked = selected.has(id);
          const level = work.detector_level;
          const levelName = level === 3 ? "explicit" : level === 2 ? "mature" : level === 1 ? "sensitive" : level === 0 ? "safe" : null;
          const blurred = blurMature && level !== undefined && level >= 2;
          const tabIndex = active?.key === key ? 0 : -1;
          const stack = representatives.get(id);
          const collapsed = collapsedStacks.has(id);
          const controls = stack && <LibraryGrouped blurred={blurred} representative={work} title={title} thumbWidth={thumbWidth}
            expandLabel={t("library.stacks.expand", {
              count: stack.count, number: number.format(stack.count), defaultValue: "Expand stack ({{number}} works)",
            })}
            disbandLabel={t("library.stacks.disband", { defaultValue: "Disband stack" })}
            tabIndex={tabIndex} onExpand={collapsed ? () => changeStack(stack.id, id, "expanded") : undefined}
            onDisband={() => changeStack(stack.id, id, "disbanded")} />;
          const heading = showDay ? <div key={`day-${day}`} className="lb-date-head" role="presentation">{dateHeadingOf(work.created_at, locale)}</div> : null;
          if (collapsed) {
            return (
              <Fragment key={key}>{heading}<div className="lb-cell" role="listitem" aria-posinset={index + 1} aria-setsize={visible.length} data-grid-work={id}
                onFocus={(event) => onCellFocus(event, key)}>{controls}</div></Fragment>
            );
          }
          return (
            <Fragment key={key}>
              {heading}
              <div className="lb-cell" role="listitem" aria-posinset={index + 1} aria-setsize={visible.length} data-grid-work={id} data-selected={checked}
                {...(blurred ? {} : events(work))}
                onFocus={(event) => onCellFocus(event, key)}
                onPointerDown={(event) => {
                  pointerStart.current = event.shiftKey ? { from: active?.work.id ?? null, ctrl: event.ctrlKey || event.metaKey } : null;
                }}
                onPointerCancel={() => { pointerStart.current = null; }}>
                <button type="button" className="lb-tile" data-work-id={id} data-blurred={blurred ? "true" : undefined} tabIndex={tabIndex}
                  aria-label={title} aria-describedby={describedBy(work) ?? dimensionId}
                  onClick={(event) => {
                    const from = pointerStart.current?.from ?? active?.work.id ?? null;
                    pointerStart.current = null;
                    const ctrl = event.ctrlKey || event.metaKey;
                    if (ctrl || event.shiftKey) onSelection(pick(selection, order, id, { ctrl, shift: event.shiftKey }, from));
                    else onOpen(id, event.currentTarget);
                  }}>
                  <HoverPicture key={id} id={id} width={work.width} height={work.height} thumbWidth={thumbWidth} />
                  {levelName && <span className={`lb-detector-badge lb-detector-${levelName}`}>{translate(`detector.${levelName}` as "detector.safe")}</span>}
                  {blurred && <span className="lb-detector-blur" aria-hidden="true">{translate("library.gallery.blurMature")}</span>}
                  <span id={dimensionId} className="lb-tile-size">
                    {scoreField && <span className="block">{translate(SCORE_LABELS[scoreField])}: {score == null ? "—" : number.format(score) + "/100"}</span>}
                    {`${number.format(work.width)} × ${number.format(work.height)}`}</span>
                </button>
                <label className="lb-pick">
                  <input type="checkbox" aria-label={pickLabel(title)} checked={checked} tabIndex={tabIndex}
                    onChange={(event) => {
                      const start = pointerStart.current;
                      pointerStart.current = null;
                      const native = event.nativeEvent;
                      if (start || (native instanceof MouseEvent && native.shiftKey)) {
                        const ctrl = start?.ctrl ?? (native instanceof MouseEvent && (native.ctrlKey || native.metaKey));
                        onSelection(pick(selection, order, id, { ctrl, shift: true }, start?.from ?? active?.work.id ?? null));
                      } else onSelection(toggle(selection, order, id));
                    }} />
                </label>
                {!stack && <a className="lb-download" tabIndex={tabIndex}
                  title={downloadLabel} aria-label={downloadLabel}
                  href={exportUrl(art.fileUrl(id), downloadFormat)}
                  download={downloadFormat === "original" ? true : id + "." + downloadFormat}>
                  <Download size={16} aria-hidden="true" />
                </a>}
                <div className="lb-review">
                  {(["disliked","kept","favorite"] as const).map(kind => {
                    const Icon = kind === "favorite" ? Star : kind === "kept" ? Check : work.disliked ? Undo2 : ArchiveX;
                    const label = kind === "disliked" && work.disliked ? translate("libraryReview.restore") : translate(`libraryReview.${kind}`);
                    return <button key={kind} type="button" tabIndex={tabIndex} disabled={batchBusy !== null}
                      title={label} aria-label={label} aria-pressed={!!work[kind]}
                      onClick={() => void useLibraryBatch.getState().mark([work], kind)}>
                      <Icon aria-hidden="true" size={16} />
                    </button>;
                  })}
                </div>
                {controls}
              </div>
            </Fragment>
          );
        })}
    </div>
  );

  return (
    <>
      {preview}
      <button type="button" className="cr-chip self-start" ref={toggleButton} aria-pressed={grouped}
        onClick={() => setGrouped((enabled) => !enabled)}>
        {t("library.stacks.toggle", { defaultValue: "Stack identical prompts" })}
      </button>
      <div className="lb-marquee-surface" ref={surfaceRef}
        onPointerDown={startMarquee}
        onPointerMove={(event) => {
          const current = drag.current;
          if (current?.pointerId !== event.pointerId) return;
          const zoom = pageZoom();
          updatePointer(event, current, zoom);
          showMarquee(event.currentTarget, current, zoom);
        }}
        onPointerUp={(event) => finishMarquee(event, true)}
        onPointerCancel={(event) => finishMarquee(event, false)}
        onLostPointerCapture={(event) => finishMarquee(event, false)}>
        {gallery}
        {marquee?.snapshot.style && <div className="lb-marquee" aria-hidden="true" style={marquee.snapshot.style} />}
      </div>
    </>
  );
}
