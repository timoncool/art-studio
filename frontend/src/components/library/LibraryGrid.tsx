import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import { art, type WorkSummary } from "../../lib/art";
import { extendTo, NO_SELECTION, pick, selectAll, toggle, type Selection } from "../create/feedLogic";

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
  onFirstUp: () => void;
};

function columnCount(grid: HTMLDivElement) {
  const cells = Array.from(grid.children);
  const first = cells[0]?.getBoundingClientRect();
  if (!first?.width) return 1;
  const nextRow = cells.findIndex((cell) => Math.abs(cell.getBoundingClientRect().top - first.top) > 1);
  return nextRow < 0 ? cells.length : nextRow;
}

export default function LibraryGrid({
  works, gridRef, size, aspect, thumbWidth, selection, onSelection, onOpen, titleOf, pickLabel, locale, onFirstUp,
}: LibraryGridProps) {
  const dimensions = useId();
  const order = works.map(({ id }) => id);
  const selected = new Set(selection.cells);
  const hasSelection = order.some((id) => selected.has(id));
  const [focused, setFocused] = useState<string | null>(null);
  const focusedControl = useRef<{ id: string; element: Element } | null>(null);
  const previousOrder = useRef(order);
  const pointerStart = useRef<{ from: string | null; ctrl: boolean } | null>(null);
  const active = focused !== null && order.includes(focused) ? focused : order[0] ?? null;
  const number = new Intl.NumberFormat(locale);

  function focusTile(grid: HTMLDivElement, id: string) {
    const tile = Array.from(grid.querySelectorAll<HTMLButtonElement>(".lb-tile"))
      .find((button) => button.dataset.workId === id);
    tile?.focus();
  }

  useLayoutEffect(() => {
    const before = previousOrder.current;
    previousOrder.current = order;
    const control = focusedControl.current;
    if (control === null || control.element.isConnected) return;
    focusedControl.current = null;

    const grid = gridRef.current;
    if (!grid || order.length === 0 || order.includes(control.id)) return;
    if (grid.ownerDocument.activeElement !== grid.ownerDocument.body) return;

    const index = before.indexOf(control.id);
    const visible = new Set(order);
    for (let distance = 1; distance < before.length; distance += 1) {
      const next = before[index + distance];
      const previous = before[index - distance];
      const sibling = visible.has(next) ? next : previous;
      if (!visible.has(sibling)) continue;
      focusTile(grid, sibling);
      return;
    }
    focusTile(grid, order[Math.max(0, Math.min(index, order.length - 1))]);
  });

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey) return;
    const target = event.target;
    const ctrl = event.ctrlKey || event.metaKey;
    let action: (() => void) | undefined;
    if (ctrl && event.key.toLowerCase() === "a" && order.length > 0) action = () => onSelection(selectAll(order));
    else if (event.key === "Escape" && hasSelection) action = () => onSelection(NO_SELECTION);
    else if (target instanceof HTMLButtonElement && target.dataset.workId !== undefined && !ctrl) {
      const id = target.dataset.workId;
      if (event.key === " ") {
        if (!event.repeat) action = () => onSelection(toggle(selection, order, id));
        else action = () => undefined;
      } else {
        const grid = event.currentTarget;
        const index = order.indexOf(id);
        const vertical = event.key === "ArrowDown" || event.key === "ArrowUp";
        const columns = vertical ? columnCount(grid) : 1;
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
          const destination = order[next];
          action = () => {
            if (destination === undefined) return;
            if (event.shiftKey) onSelection(extendTo(selection, order, id, destination));
            focusTile(grid, destination);
          };
        }
      }
    }
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  }

  return (
    <div className="lb-grid" role="list" ref={gridRef} data-aspect={aspect} data-has-selection={hasSelection}
      style={{ "--lb-tile-size": `${size}px` } as CSSProperties} onKeyDown={onKeyDown}
      onBlur={() => { focusedControl.current = null; }}>
      {works.map((work) => {
        const { id } = work;
        const title = titleOf(work);
        const dimensionId = `${dimensions}-${encodeURIComponent(id)}`;
        const checked = selected.has(id);
        const tabIndex = active === id ? 0 : -1;
        return (
          <div key={id} className="lb-cell" role="listitem" data-selected={checked}
            onFocus={(event) => {
              focusedControl.current = { id, element: event.target };
              setFocused(id);
            }}
            onPointerDown={(event) => {
              pointerStart.current = event.shiftKey ? { from: active, ctrl: event.ctrlKey || event.metaKey } : null;
            }}
            onPointerCancel={() => { pointerStart.current = null; }}>
            <button type="button" className="lb-tile" data-work-id={id} title={title} tabIndex={tabIndex}
              aria-label={title} aria-describedby={dimensionId}
              onClick={(event) => {
                const from = pointerStart.current?.from ?? active;
                pointerStart.current = null;
                const ctrl = event.ctrlKey || event.metaKey;
                if (ctrl || event.shiftKey) onSelection(pick(selection, order, id, { ctrl, shift: event.shiftKey }, from));
                else onOpen(id, event.currentTarget);
              }}>
              <img src={art.thumbUrl(id, thumbWidth)} width={work.width} height={work.height} alt="" loading="lazy" />
              <span id={dimensionId} className="lb-tile-size">{`${number.format(work.width)} × ${number.format(work.height)}`}</span>
            </button>
            <label className="lb-pick">
              <input type="checkbox" aria-label={pickLabel(title)} checked={checked} tabIndex={tabIndex}
                onChange={(event) => {
                  const start = pointerStart.current;
                  pointerStart.current = null;
                  const native = event.nativeEvent;
                  if (start || (native instanceof MouseEvent && native.shiftKey)) {
                    const ctrl = start?.ctrl ?? (native instanceof MouseEvent && (native.ctrlKey || native.metaKey));
                    onSelection(pick(selection, order, id, { ctrl, shift: true }, start?.from ?? active));
                  } else onSelection(toggle(selection, order, id));
                }} />
            </label>
          </div>
        );
      })}
    </div>
  );
}
