import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { openKeys } from "../../lib/settingsNav";
import { ArrowLeft, ChevronRight, CircleHelp, Keyboard, Move, PanelRightClose, PictureInPicture2, Search, X } from "lucide-react";
import { useFrame } from "../../lib/frame";
import { CHECKED_ON, HELP_TOPICS, NVIDIA_DRIVER_FLOOR, searchHelp } from "../../lib/helpTopics";
import { keyLabel, useKeymap } from "../../lib/keyStore";
import { UNDO_MIN_MS } from "../../lib/undo";
import { useFloatable } from "../../lib/useFloatable";
import { interceptEscape } from "../../lib/escape";
import type { PanelGeometry } from "../../lib/layouts";
import { modalOpen } from "../../lib/modal";
import { pageZoom, UI_SCALE_EVENT } from "../../lib/uiScale";
import AboutBlocks from "./AboutBlocks";
import { Problem } from "./Problem";

const WIDTH = 360;
const MIN_WORKSPACE = 360;
const MIN_DRAWER_HEIGHT = 240;
const GUTTER = 4;
const placementKey = "fl:help:on";
const positionKey = "fl:help:pos";

type Bounds = { left: number; top: number; right: number; bottom: number };
type Drawer = { left: number; top: number; width: number; height: number };

function visibleViewport(scale = pageZoom()): Bounds {
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  const width = viewport?.width ?? window.innerWidth;
  const height = viewport?.height ?? window.innerHeight;
  return { left: left / scale, top: top / scale, right: (left + width) / scale, bottom: (top + height) / scale };
}

function visibleClientRects(target: HTMLElement): Bounds[] {
  const clip = visibleViewport(1);
  const scale = pageZoom();
  const clipsOverflow = /^(auto|scroll|hidden|clip|overlay)$/;
  let ancestor: HTMLElement | null = target;
  while (ancestor) {
    const { position, overflowX, overflowY } = getComputedStyle(ancestor);
    if (ancestor !== target && ancestor !== document.scrollingElement && ancestor !== document.documentElement) {
      const clipX = clipsOverflow.test(overflowX);
      const clipY = clipsOverflow.test(overflowY);
      if (clipX || clipY) {
        const bounds = ancestor.getBoundingClientRect();
        const left = bounds.left + ancestor.clientLeft * scale;
        const top = bounds.top + ancestor.clientTop * scale;
        if (clipX) {
          clip.left = Math.max(clip.left, left);
          clip.right = Math.min(clip.right, left + ancestor.clientWidth * scale);
        }
        if (clipY) {
          clip.top = Math.max(clip.top, top);
          clip.bottom = Math.min(clip.bottom, top + ancestor.clientHeight * scale);
        }
      }
    }
    // Out-of-flow boxes escape overflow clips between them and their containing block.
    const parent: Element | null = position === "fixed" || position === "absolute" ? ancestor.offsetParent : ancestor.parentElement;
    ancestor = parent instanceof HTMLElement ? parent : null;
  }
  return Array.from(target.getClientRects(), (rect) => ({
    left: Math.max(rect.left, clip.left),
    top: Math.max(rect.top, clip.top),
    right: Math.min(rect.right, clip.right),
    bottom: Math.min(rect.bottom, clip.bottom),
  })).filter((rect) => rect.left < rect.right && rect.top < rect.bottom);
}

function hitCoordinates(start: number, end: number, helpStart: number, helpEnd: number): Set<number> {
  const edges = [start, ...[helpStart, helpEnd].filter((edge) => start < edge && edge < end), end];
  const inset = Math.min(0.5, (end - start) / 2);
  // Include the exterior strips and inset corners, even when the center is covered.
  return new Set([...edges.slice(1).map((edge, index) => (edges[index] + edge) / 2), start + inset, end - inset]);
}

function coveredByHelp(target: HTMLElement, surface: HTMLElement): boolean {
  const rects = visibleClientRects(target);
  if (rects.length === 0) return false;
  const help = surface.getBoundingClientRect();
  let covered = false;
  for (const rect of rects) {
    const xs = hitCoordinates(rect.left, rect.right, help.left, help.right);
    const ys = hitCoordinates(rect.top, rect.bottom, help.top, help.bottom);
    for (const x of xs) {
      for (const y of ys) {
        const hits = document.elementsFromPoint(x, y);
        const [top] = hits;
        if (!top) continue;
        if (target.contains(top)) return false;
        if (surface.contains(top) && hits.some((hit) => target.contains(hit))) covered = true;
      }
    }
  }
  return covered;
}

function readGeometry(): { geometry: PanelGeometry; positionProblem: string | null } {
  const placement = localStorage.getItem(placementKey) === "1" ? "floating" : "dock";
  const saved = localStorage.getItem(positionKey);
  if (saved === null) return { geometry: { placement }, positionProblem: null };
  const invalid = { geometry: { placement }, positionProblem: "help.position_invalid" } as const;
  try {
    const position = JSON.parse(saved) as { x?: unknown; y?: unknown } | null;
    const x = position?.x;
    const y = position?.y;
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return invalid;
    return { geometry: { placement, x, y }, positionProblem: null };
  } catch {
    return invalid;
  }
}

export default function HelpPanel({ shell, workspaceKey }: { shell?: RefObject<HTMLDivElement | null>; workspaceKey?: string }) {
  const { t } = useTranslation();
  const open = useFrame((s) => s.helpOpen);
  const topicId = useFrame((s) => s.helpTopic);
  const query = useFrame((s) => s.helpQuery);
  const { closeHelp, setHelpTopic, setHelpQuery } = useFrame.getState();
  const [{ geometry, positionProblem }, setKept] = useState(readGeometry);
  const preference = geometry.placement;
  const writeGeometry = useCallback((next: PanelGeometry) => {
    if (next.placement !== preference) {
      localStorage.setItem(placementKey, next.placement === "floating" ? "1" : "0");
      setKept((kept) => ({ ...kept, geometry: { ...kept.geometry, placement: next.placement } }));
    } else {
      localStorage.setItem(positionKey, JSON.stringify({ x: next.x, y: next.y }));
      setKept((kept) => ({ ...kept, geometry: next }));
    }
  }, [preference]);
  const [layout, setLayout] = useState<{ viewport: Bounds; drawer: Drawer | null }>(() => ({
    viewport: visibleViewport(), drawer: null,
  }));
  const { viewport, drawer } = layout;
  const viewportHeight = viewport.bottom - viewport.top;
  const viewportWidth = viewport.right - viewport.left;
  const width = Math.max(0, Math.min(WIDTH, viewportWidth - 2 * GUTTER));
  const initial = { x: viewport.right - WIDTH - 24, y: viewport.top + 72 };
  const x = Math.max(viewport.left + GUTTER, Math.min(viewport.right - width - GUTTER, geometry.x ?? initial.x));
  const y = Math.max(viewport.top + GUTTER, Math.min(viewport.bottom - 164, geometry.y ?? initial.y));
  const float = useFloatable("help", initial, {
    geometry: { placement: preference, x, y },
    writeGeometry,
  });
  const panel = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const recovery = useRef<HTMLDivElement>(null);
  const focus = useFrame((s) => s.helpFocus);
  const overlays = float.floating || drawer !== null;
  useLayoutEffect(() => {
    if (!open) return;
    const row = shell?.current;
    const rail = row?.querySelector<HTMLElement>("[data-rail]");
    const chrome = row
      ? Array.from(row.querySelectorAll<HTMLElement>("[data-help-workspace] .cr-screen > :is(.cr-rail, .cr-panel, .cr-strip)"))
      : [];
    const visual = window.visualViewport;
    const measure = () => {
      const visible = visibleViewport();
      if (!row) {
        setLayout({ viewport: visible, drawer: null });
        return;
      }
      const scale = pageZoom();
      const bounds = row.getBoundingClientRect();
      const rowRight = bounds.right / scale;
      const rowTop = bounds.top / scale;
      const shellLeft = Math.max(visible.left, bounds.left / scale);
      const shellRight = Math.min(visible.right, rowRight);
      const shellTop = Math.max(visible.top, rowTop);
      const shellBottom = Math.min(visible.bottom, bounds.bottom / scale);
      // A sliver of the row must not sacrifice the controls or the scrollable body.
      const minHeight = Math.min(MIN_DRAWER_HEIGHT, visible.bottom - visible.top - 2 * GUTTER);
      const fitsVertically = shellBottom - shellTop >= minHeight + 2 * GUTTER;
      // Count only in-flow chrome so Help cannot change its own docking budget.
      let reserved = rail?.offsetWidth ?? 0;
      for (const item of chrome) {
        const { position } = getComputedStyle(item);
        if (position !== "fixed" && position !== "absolute") reserved += item.offsetWidth;
      }
      const viewportWidth = visible.right - visible.left;
      const shellWidth = shellRight - shellLeft;
      if (fitsVertically && rowTop >= visible.top && rowRight <= visible.right &&
        Math.min(row.clientWidth, shellWidth) - reserved >= WIDTH + MIN_WORKSPACE) {
        setLayout({ viewport: visible, drawer: null });
        return;
      }
      const width = Math.max(0, Math.min(WIDTH, viewportWidth - 2 * GUTTER));
      const top = (fitsVertically ? shellTop : visible.top) + GUTTER;
      const height = Math.max(0, (fitsVertically ? shellBottom : visible.bottom) - GUTTER - top);
      const right = shellWidth >= width + 2 * GUTTER ? shellRight : visible.right;
      const left = right - GUTTER - width;
      setLayout({ viewport: visible, drawer: { top, left, width, height } });
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && panel.current?.contains(event.target)) return;
      measure();
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (row) observer.observe(row);
    for (const item of chrome) observer.observe(item);
    if (rail) observer.observe(rail);
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    window.addEventListener("resize", measure);
    window.addEventListener(UI_SCALE_EVENT, measure);
    visual?.addEventListener("scroll", measure, { passive: true });
    visual?.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", measure);
      window.removeEventListener(UI_SCALE_EVENT, measure);
      visual?.removeEventListener("scroll", measure);
      visual?.removeEventListener("resize", measure);
    };
  }, [open, shell, workspaceKey]);
  useLayoutEffect(() => {
    if (!open || !focus) return;
    if (!modalOpen()) {
      const target = search.current ?? recovery.current?.querySelector("button");
      target?.focus({ preventScroll: true });
    }
    useFrame.getState().helpFocused();
  }, [open, focus, positionProblem]);
  const redirectCoveredFocus = useCallback((target: EventTarget | null) => {
    const surface = panel.current;
    if (!(target instanceof HTMLElement) || !surface || surface.dataset.helpPanel === "docked" ||
      surface.contains(target) || target === document.body || modalOpen()) return false;
    if (!coveredByHelp(target, surface)) return false;
    (search.current ?? surface).focus({ preventScroll: true });
    return true;
  }, []);
  useLayoutEffect(() => {
    if (open) redirectCoveredFocus(document.activeElement);
  }, [open, layout, overlays, x, y, redirectCoveredFocus]);
  useLayoutEffect(() => {
    if (!open) return;
    const onFocus = (event: FocusEvent) => redirectCoveredFocus(event.target);
    const onActivation = (event: KeyboardEvent) => {
      const activates = event.key === " " || (event.key === "Enter" && event.type === "keydown");
      if (!activates || !redirectCoveredFocus(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("focusin", onFocus, true);
    document.addEventListener("keydown", onActivation, true);
    document.addEventListener("keyup", onActivation, true);
    return () => {
      document.removeEventListener("focusin", onFocus, true);
      document.removeEventListener("keydown", onActivation, true);
      document.removeEventListener("keyup", onActivation, true);
    };
  }, [open, redirectCoveredFocus]);
  useLayoutEffect(() => {
    if (!open) return;
    return interceptEscape((event) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || modalOpen()
        || !(event.target instanceof Node) || !panel.current?.contains(event.target)) return false;
      const { helpQuery, helpTopic } = useFrame.getState();
      if (positionProblem || (!helpQuery.trim() && !helpTopic)) closeHelp();
      else {
        if (helpQuery.trim()) setHelpQuery("");
        else setHelpTopic(null);
        search.current?.focus({ preventScroll: true });
      }
      return true;
    });
  }, [closeHelp, open, positionProblem, setHelpQuery, setHelpTopic]);

  useKeymap();
  const [create, palette, help, settings, shortcuts] = ["create-go", "palette", "help", "settings", "shortcuts"].map(keyLabel);
  const values = useMemo(() => ({
    create, palette, help, settings, shortcuts,
    seconds: UNDO_MIN_MS / 1000, driver: NVIDIA_DRIVER_FLOOR, ...CHECKED_ON,
  }), [create, palette, help, settings, shortcuts]);
  const entries = useMemo(() => HELP_TOPICS.map((topic) => ({
    id: topic.id,
    title: t(topic.title),
    parts: topic.parts.map((part) => ({ head: "head" in part ? t(part.head) : null, text: t(part.text, values) })),
  })).map((entry) => ({ ...entry, text: entry.parts.map((part) => `${part.head ?? ""} ${part.text}`).join(" ") })), [t, values]);

  if (!open) return null;
  const asked = query.trim() !== "";
  const found = searchHelp(entries, query);
  const shown = asked ? null : entries.find((entry) => entry.id === topicId) ?? null;
  const placement = float.floating ? "floating" : drawer ? "drawer" : "docked";
  const onKey = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || modalOpen() ||
      !(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    if (event.key === "Enter" || event.key === " ") {
      event.stopPropagation();
      return;
    }
    if (!overlays || event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button, input, a[href]"))
      .filter((control) => control.tabIndex >= 0 && !control.matches(":disabled"));
    const first = controls[0];
    const last = controls.at(-1);
    const active = document.activeElement;
    if (active !== (event.shiftKey ? first : last) && controls.some((control) => control === active)) return;
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  };
  const setTopic = (topic: typeof topicId) => {
    setHelpTopic(topic);
    search.current?.focus({ preventScroll: true });
  };
  const resetPosition = () => {
    try {
      localStorage.removeItem(positionKey);
    } catch {
      setKept((kept) => ({ ...kept, positionProblem: "help.position_reset_failed" }));
      return;
    }
    setKept({ geometry: { placement: preference }, positionProblem: null });
    useFrame.getState().openHelp();
  };
  const icon = "grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--color-muted)] transition-colors hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)]";
  const content = (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] px-3 py-2">
        <Search size={14} className="shrink-0 text-[var(--color-muted)]" />
        <input ref={search} type="search" value={query} onChange={(event) => setHelpQuery(event.target.value)} placeholder={t("frame.help.search")} aria-label={t("frame.help.search")}
          className="min-w-0 flex-1 bg-transparent text-[13px] focus:outline-none" />
      </div>
      <button type="button" onClick={openKeys} className="flex items-center gap-2 px-3 py-2 text-xs border-b border-[var(--color-border)] hover:text-[var(--color-accent)]">
        <Keyboard aria-hidden="true" size={15} />{t("hotkeys.title")}
      </button>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain break-words px-3 py-3">
        {shown ? (
          <article aria-labelledby="help-topic-title">
            <button type="button" onClick={() => setTopic(null)} className="mb-2 inline-flex items-center gap-1.5 rounded text-[12px] text-[var(--color-muted)] transition-colors hover:text-[var(--color-text)]"><ArrowLeft size={13} />{t("frame.help.back")}</button>
            <h3 id="help-topic-title" className="text-[15px] font-semibold">{shown.title}</h3>
            {shown.parts.map((part, at) => (
              <div key={at} className="mt-3">
                {part.head && <h4 className="mb-1 text-[13px] font-semibold text-[var(--color-text)]">{part.head}</h4>}
                <p className="text-[13px] leading-relaxed text-[var(--color-muted)]">{part.text}</p>
              </div>
            ))}
          </article>
        ) : (
          <>
            {found.length === 0 ? (
              <div className="py-6 text-center text-[13px] text-[var(--color-muted)]">
                <p className="break-words">{t("frame.help.none", { query: query.trim() })}</p>
                <button type="button" onClick={() => { setHelpQuery(""); search.current?.focus({ preventScroll: true }); }}
                  className="mt-3 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-1.5 text-[12px] text-[var(--color-text)] transition-colors hover:border-[var(--color-accent)]">{t("frame.help.clear")}</button>
              </div>
            ) : (
              <ul aria-label={t("frame.help.topics")} className="space-y-0.5">
                {found.map((entry) => (
                  <li key={entry.id}>
                    <button type="button" data-help-topic={entry.id} onClick={() => { setHelpQuery(""); setTopic(entry.id); }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] text-[var(--color-text)] transition-colors hover:bg-[var(--color-surface-2)]">
                      <span className="min-w-0 flex-1">{entry.title}</span>
                      <ChevronRight size={14} className="shrink-0 text-[var(--color-muted)]" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {!asked && (
              <>
                <p className="mt-4 border-t border-[var(--color-border)] pt-3 text-[11px] leading-snug text-[var(--color-muted)]">{t("frame.help.offline")}</p>
                <div className="mt-4"><AboutBlocks /></div>
                <section className="mt-4" data-help-part="rollback">
                  <h4 className="mb-1.5 text-[11px] uppercase tracking-[0.14em] text-[var(--color-muted)]">{t("shell.help.rollbackTitle")}</h4>
                  <p className="text-[12px] leading-relaxed text-[var(--color-muted)]">{t("shell.help.rollbackBody")}</p>
                </section>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
  return (
    <aside ref={panel} tabIndex={-1} aria-labelledby="help-panel-title" data-help-panel={placement} onKeyDown={onKey}
      style={float.floating ? {
        left: x, top: y, width, maxHeight: Math.max(0, Math.min(viewportHeight * 0.72, 640, viewport.bottom - y - GUTTER)),
      } : drawer ?? { width: WIDTH }}
      className={`flex min-h-0 flex-col overflow-hidden ${overlays
        ? "glass-panel fixed z-50 rounded-xl"
        : "shrink-0 border-l border-[var(--color-border)] bg-[var(--color-surface)]"}`}>
      <div onPointerDown={float.floating && !positionProblem ? (event) => {
        if ((event.target as Element).closest("button")) return;
        const scale = pageZoom();
        float.onDragStart({
          ...event, preventDefault: () => event.preventDefault(),
          clientX: event.clientX + (float.pos.x - x) * scale,
          clientY: event.clientY + (float.pos.y - y) * scale,
        });
      } : undefined}
        className={`flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] px-3 py-2.5 ${float.floating && !positionProblem ? (float.dragging ? "cursor-grabbing" : "cursor-grab") : ""}`}>
        {float.floating && !positionProblem ? <Move size={14} className="shrink-0 text-[var(--color-muted)]" />
          : <CircleHelp size={16} className="shrink-0 text-[var(--color-accent)]" />}
        <h2 id="help-panel-title" className="min-w-0 flex-1 truncate text-[14px] font-semibold">{t("frame.help.title")}</h2>
        {!positionProblem && <button type="button" onClick={float.floating ? float.dock : float.pop}
          title={t(float.floating ? "frame.help.dock" : "frame.help.detach")} aria-label={t(float.floating ? "frame.help.dock" : "frame.help.detach")}
          className={icon}>{float.floating ? <PanelRightClose size={15} /> : <PictureInPicture2 size={15} />}</button>}
        <button type="button" onClick={closeHelp} title={t("frame.help.close")} aria-label={t("frame.help.close")} className={icon}><X size={15} /></button>
      </div>
      {positionProblem ? <div ref={recovery} className="min-h-0 overflow-y-auto overscroll-contain p-3">
        <Problem problem={{ text: t("setup.error"), code: positionProblem }}
          actions={[{ label: t("canvasRegion.reset"), run: resetPosition }]} />
      </div> : content}
    </aside>
  );
}
