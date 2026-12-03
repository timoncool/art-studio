import { useCallback, useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { pageZoom, UI_SCALE_EVENT } from "../../../lib/uiScale";
import { SearchFilterGroups } from "./FiltersMenu";
import { filterCount } from "./worksQuery";

type FeedFiltersMenuProps = Omit<ComponentProps<typeof SearchFilterGroups>, "mode">;

function enabledItems(menu: HTMLDivElement) {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]'))
    .filter((item) => !item.disabled && item.getAttribute("aria-disabled") !== "true");
}

function positionMenu(trigger: HTMLButtonElement, menu: HTMLDivElement) {
  const margin = 8;
  const gap = 4;
  const zoom = pageZoom();
  const width = window.innerWidth / zoom;
  const height = window.innerHeight / zoom;
  const anchor = trigger.getBoundingClientRect();
  const menuWidth = Math.max(0, Math.min(260, width - 2 * margin));
  menu.style.width = `${menuWidth}px`;
  menu.style.minWidth = "0";
  const below = Math.max(margin, Math.min(height - margin, anchor.bottom / zoom + gap));
  const above = Math.max(margin, Math.min(height - margin, anchor.top / zoom - gap));
  const belowSpace = height - margin - below;
  const aboveSpace = above - margin;
  const desired = Math.min(height * 0.6, menu.scrollHeight);
  const flip = desired > belowSpace && aboveSpace > belowSpace;
  menu.style.left = `${Math.max(margin, Math.min(anchor.left / zoom, width - margin - menuWidth))}px`;
  menu.style.right = "auto";
  menu.style.top = flip ? "auto" : `${below}px`;
  menu.style.bottom = flip ? `${height - above}px` : "auto";
  menu.style.maxHeight = `${Math.min(height * 0.6, flip ? aboveSpace : belowSpace)}px`;
  menu.style.overflowY = "auto";
}

export default function FeedFiltersMenu({ store, ...props }: FeedFiltersMenuProps) {
  const { t, i18n } = useTranslation();
  const count = store((current) => filterCount(current.state));
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const focusIndex = useRef(0);
  const close = useCallback(() => {
    trigger.current?.focus();
    setOpen(false);
  }, []);

  useLayoutEffect(() => {
    const panel = menu.current;
    const button = trigger.current;
    if (!open || !panel || !button) return;

    focusIndex.current = 0;
    enabledItems(panel)[0]?.focus();
    const position = () => positionMenu(button, panel);
    position();

    const changed = new MutationObserver(() => {
      const items = enabledItems(panel);
      if (!items.some((item) => item === document.activeElement)) {
        (items[focusIndex.current] ?? items[0])?.focus();
      }
      position();
    });
    changed.observe(panel, {
      childList: true, characterData: true, attributes: true, attributeFilter: ["aria-disabled", "disabled"], subtree: true,
    });

    const outside = (event: MouseEvent) => {
      if (event.target instanceof Node && !panel.contains(event.target) && !button.contains(event.target)) close();
    };
    document.addEventListener("click", outside);
    window.addEventListener("resize", position);
    window.addEventListener(UI_SCALE_EVENT, position);
    window.addEventListener("scroll", position, true);
    return () => {
      changed.disconnect();
      document.removeEventListener("click", outside);
      window.removeEventListener("resize", position);
      window.removeEventListener(UI_SCALE_EVENT, position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open, close]);

  function handleMenuKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === "Tab") {
      close();
      return;
    }
    const items = enabledItems(event.currentTarget);
    let next: HTMLButtonElement | undefined;
    const current = items.findIndex((item) => item === document.activeElement);
    switch (event.key) {
      case "Escape": close(); break;
      case "ArrowDown": next = items[(current + 1) % items.length]; break;
      case "ArrowUp": next = items[current <= 0 ? items.length - 1 : current - 1]; break;
      case "Home": next = items[0]; break;
      case "End": next = items.at(-1); break;
      case " ":
      case "Enter": event.stopPropagation(); return;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    next?.focus();
  }

  const label = t("create.search.filters");
  return (
    <>
      <button type="button" ref={trigger} className="cr-chip" aria-haspopup="menu"
        aria-expanded={open} aria-controls={open ? id : undefined}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.nativeEvent.isComposing) return;
          if (event.key === "Enter" || event.key === " ") event.stopPropagation();
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(true);
          }
        }}
        onClick={() => { if (open) close(); else setOpen(true); }}>
        {label}{count > 0 && ` (${new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language).format(count)})`}
      </button>
      {open && createPortal(
        <div id={id} ref={menu} className="cr-menu cr-context cr-feed-filter-menu" role="menu" aria-label={label} onKeyDown={handleMenuKey}
          onFocus={(event) => {
            const index = enabledItems(event.currentTarget).findIndex((item) => item === document.activeElement);
            if (index >= 0) focusIndex.current = index;
          }}>
          <SearchFilterGroups store={store} mode="menu" {...props} />
        </div>,
        document.body,
      )}
    </>
  );
}
