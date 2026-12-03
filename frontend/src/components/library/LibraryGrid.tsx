import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { art, type WorkSummary } from "../../lib/art";
import { extendTo, NO_SELECTION, pick, selectAll, toggle, type Selection } from "../create/feedLogic";
import LibraryGrouped from "./LibraryGrouped";
import { exactPromptStacks } from "./libraryGrouping";

type StackKey = `library.stacks.${"toggle" | "expand" | "disband"}`;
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
  const { t: translate } = useTranslation();
  const t = translate as typeof translate & ((key: StackKey, options: {
    defaultValue: string; count?: number; number?: string;
  }) => string);
  const dimensions = useId();
  const order = works.map(({ id }) => id);
  const selected = new Set(selection.cells);
  const hasSelection = order.some((id) => selected.has(id));
  const [grouped, setGrouped] = useState(false);
  const [stackViews, setStackViews] = useState(new Map<string, StackView>());
  const stacks = useMemo(() => grouped ? exactPromptStacks(works) : [], [grouped, works]);
  if (stackViews.size > 0) {
    const candidates = new Set(stacks.map(({ id }) => id));
    const currentViews = [...stackViews].filter(([id]) => candidates.has(id));
    if (currentViews.length !== stackViews.size) setStackViews(new Map(currentViews));
  }
  const representatives = new Map(stacks
    .filter(({ id }) => stackViews.get(id) !== "disbanded")
    .map((stack) => [stack.representative.id, stack]));
  const collapsedStacks = new Map<string, string>();
  const collapsedMembers = new Map<string, string>();
  for (const stack of representatives.values()) {
    if (stackViews.get(stack.id) === "expanded" || stack.workIds.some((id) => selected.has(id))) continue;
    collapsedStacks.set(stack.representative.id, stack.id);
    for (const id of stack.workIds.slice(1)) collapsedMembers.set(id, stack.representative.id);
  }
  const visible = works.filter(({ id }) => !collapsedMembers.has(id))
    .map((work) => ({ work, key: collapsedStacks.get(work.id) ?? `work:${work.id}` }));
  const [focused, setFocused] = useState<string | null>(null);
  const focusedControl = useRef<{ cell: HTMLDivElement; element: Element } | null>(null);
  const previousOrder = useRef(order);
  const pointerStart = useRef<{ from: string | null; ctrl: boolean } | null>(null);
  const requestedFocus = useRef<string | null>(null);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const active = visible.find(({ key }) => key === focused) ?? visible[0];
  const number = new Intl.NumberFormat(locale);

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
    const id = requested ?? (lostFocus ? control.cell.dataset.gridWork : undefined);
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
    tile?.focus();
  });

  function changeStack(id: string, representative: string, view: StackView) {
    requestedFocus.current = representative;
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
        const index = tiles.indexOf(target);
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
          const destination = tiles[next];
          action = () => {
            if (destination === undefined) return;
            const destinationId = destination.dataset.workId ?? destination.dataset.stackRepresentative;
            if (event.shiftKey && id !== undefined && destinationId !== undefined) {
              onSelection(extendTo(selection, order, id, destinationId));
            }
            destination.focus();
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
      style={{ "--lb-tile-size": `${size}px` } as CSSProperties} onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) focusedControl.current = null;
      }}>
      {visible.map(({ work, key }) => {
        const { id } = work;
        const title = titleOf(work);
        const dimensionId = `${dimensions}-${encodeURIComponent(id)}`;
        const checked = selected.has(id);
        const tabIndex = active?.key === key ? 0 : -1;
        const stack = representatives.get(id);
        const collapsed = collapsedStacks.has(id);
        const controls = stack && <LibraryGrouped representative={work} title={title} thumbWidth={thumbWidth}
          expandLabel={t("library.stacks.expand", {
            count: stack.count, number: number.format(stack.count), defaultValue: "Expand stack ({{number}} works)",
          })}
          disbandLabel={t("library.stacks.disband", { defaultValue: "Disband stack" })}
          tabIndex={tabIndex} onExpand={collapsed ? () => changeStack(stack.id, id, "expanded") : undefined}
          onDisband={() => changeStack(stack.id, id, "disbanded")} />;
        if (collapsed) {
          return <div key={key} className="lb-cell" role="listitem" data-grid-work={id}
            onFocus={(event) => onCellFocus(event, key)}>{controls}</div>;
        }
        return (
          <div key={key} className="lb-cell" role="listitem" data-grid-work={id} data-selected={checked}
            onFocus={(event) => onCellFocus(event, key)}
            onPointerDown={(event) => {
              pointerStart.current = event.shiftKey ? { from: active?.work.id ?? null, ctrl: event.ctrlKey || event.metaKey } : null;
            }}
            onPointerCancel={() => { pointerStart.current = null; }}>
            <button type="button" className="lb-tile" data-work-id={id} title={title} tabIndex={tabIndex}
              aria-label={title} aria-describedby={dimensionId}
              onClick={(event) => {
                const from = pointerStart.current?.from ?? active?.work.id ?? null;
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
                    onSelection(pick(selection, order, id, { ctrl, shift: true }, start?.from ?? active?.work.id ?? null));
                  } else onSelection(toggle(selection, order, id));
                }} />
            </label>
            {controls}
          </div>
        );
      })}
    </div>
  );

  return (
    <>
      <button type="button" className="cr-chip self-start" ref={toggleButton} aria-pressed={grouped}
        onClick={() => setGrouped((enabled) => !enabled)}>
        {t("library.stacks.toggle", { defaultValue: "Stack identical prompts" })}
      </button>
      {gallery}
    </>
  );
}
