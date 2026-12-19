import interact from "interactjs";
import { useEffect, useRef } from "react";
import { pageZoom, UI_SCALE_EVENT } from "../../lib/uiScale";

export default function PanelResize({ left, floating, label }: { left: boolean; floating: boolean; label: string }) {
  const grip = useRef<HTMLDivElement>(null);
  const vertical = useRef<HTMLDivElement>(null);
  const key = "art:panel:" + (left ? "gallery" : "settings") + (floating ? ":float" : ":dock");
  const rightEdge = left || floating;
  const min = left ? 190 : 284;
  useEffect(() => {
    const handle = grip.current!;
    const panel = handle.parentElement!;
    const bottom = vertical.current;
    const peer = panel.parentElement?.querySelector<HTMLElement>(left ? ".cr-panel" : ".cr-strip");
    const width = (px: number, setWidth = true) => {
      const zoom = pageZoom();
      const docked = peer?.matches('[aria-hidden="false"]:not(.cr-float,.cr-strip-float)');
      const room = floating ? (window.innerWidth - panel.getBoundingClientRect().left) / zoom - 4 :
        left && window.innerWidth / zoom <= 850 ? window.innerWidth / zoom - 112 :
        (panel.parentElement?.clientWidth || window.innerWidth / zoom) - (docked ? peer!.offsetWidth : 0) - 310;
      const max = floating ? Math.max(1, Math.min(left ? 640 : 480, Math.floor(room))) : Math.max(min, Math.floor(room));
      const lower = Math.min(min, max);
      const value = Math.max(lower, Math.min(max, Math.round(px)));
      handle.setAttribute("aria-valuemin", String(lower));
      if (setWidth) panel.style.setProperty("--panel-w", value + "px");
      handle.setAttribute("aria-valuenow", String(value));
      handle.setAttribute("aria-valuemax", String(max));
    };
    const height = (px: number, setHeight = true) => {
      const room = (window.innerHeight - panel.getBoundingClientRect().top) / pageZoom() - 4;
      const max = Math.max(1, Math.min(900, Math.floor(room)));
      const lower = Math.min(180, max);
      const value = Math.max(lower, Math.min(max, Math.round(px)));
      bottom?.setAttribute("aria-valuemin", String(lower));
      if (setHeight) panel.style.setProperty("--panel-h", value + "px");
      bottom?.setAttribute("aria-valuenow", String(Math.round(value)));
      bottom?.setAttribute("aria-valuemax", String(max));
    };
    const saved = (name: string) => {
      try { return Number(localStorage.getItem(name)); } catch { return 0; }
    };
    const persist = (name: string, value: number) => {
      try { localStorage.setItem(name, String(value)); } catch { /* Resize still works without storage. */ }
    };
    const restore = () => {
      const w = saved(key);
      const h = saved(key + ":h");
      if (Number.isFinite(w) && w > 0) width(w);
      else width(panel.offsetWidth, false);
      if (floating && Number.isFinite(h) && h > 0) height(h);
      else if (floating) height(panel.offsetHeight, false);
    };
    const save = (saveWidth: boolean, saveHeight: boolean) => {
      // Don't save a viewport-clamped dimension the user didn't touch.
      if (saveWidth) persist(key, panel.offsetWidth);
      if (floating && saveHeight) persist(key + ":h", panel.offsetHeight);
      panel.classList.remove("cr-sizing");
    };
    const keyboard = (event: KeyboardEvent) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      panel.classList.add("cr-sizing");
      width(event.key === "Home" ? min : event.key === "End" ? window.innerWidth / pageZoom() :
        panel.offsetWidth + (event.key === "ArrowRight" === rightEdge ? 16 : -16));
      save(true, false);
    };
    const keyboardHeight = (event: KeyboardEvent) => {
      if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      height(event.key === "Home" ? 180 : event.key === "End" ? window.innerHeight / pageZoom() :
        panel.offsetHeight + (event.key === "ArrowDown" ? 16 : -16));
      persist(key + ":h", panel.offsetHeight);
    };
    restore();
    bottom?.addEventListener("keydown", keyboardHeight);
    handle.addEventListener("keydown", keyboard);
    window.addEventListener("resize", restore);
    window.addEventListener(UI_SCALE_EVENT, restore);
    // Opening or docking the opposite side can change the available width without a window resize.
    const settled = () => { if (!panel.classList.contains("cr-sizing")) restore(); };
    const afterOpen = (event: TransitionEvent) => {
      if (event.target === panel && event.propertyName === "width") settled();
    };
    panel.addEventListener("transitionend", afterOpen);
    const peerChanges = new MutationObserver(settled);
    let moveWatcher: MutationObserver | undefined;
    if (floating) {
      // A move can change the space below or beside the grip without a viewport resize.
      let origin = panel.style.left + "/" + panel.style.top;
      const moved = new MutationObserver(() => {
        const next = panel.style.left + "/" + panel.style.top;
        if (next === origin) return;
        origin = next;
        settled();
      });
      moved.observe(panel, { attributes: true, attributeFilter: ["style"] });
      moveWatcher = moved;
    }
    if (!floating && peer) {
      peerChanges.observe(peer, { attributes: true, attributeFilter: ["aria-hidden", "class"] });
      peer.addEventListener("transitionend", settled);
    }
    const instance = interact(panel).resizable({
      edges: { left: !rightEdge && ".cr-width", right: rightEdge && ".cr-width", bottom: floating && ".cr-height" },
      listeners: {
        start: () => panel.classList.add("cr-sizing"),
        move(event) {
          if (event.edges.left || event.edges.right) width(event.rect.width / pageZoom());
          if (event.edges.bottom) height(event.rect.height / pageZoom());
        },
        end(event) { save(!!(event.edges.left || event.edges.right), !!event.edges.bottom); },
      },
    });
    return () => {
      instance.unset();
      handle.removeEventListener("keydown", keyboard);
      bottom?.removeEventListener("keydown", keyboardHeight);
      window.removeEventListener("resize", restore);
      window.removeEventListener(UI_SCALE_EVENT, restore);
      panel.removeEventListener("transitionend", afterOpen);
      peerChanges.disconnect();
      moveWatcher?.disconnect();
      peer?.removeEventListener("transitionend", settled);
      panel.style.removeProperty("--panel-w");
      panel.style.removeProperty("--panel-h");
      panel.classList.remove("cr-sizing");
    };
  }, [key, left, min, floating, rightEdge]);
  return <>
    <div ref={grip} role="separator" aria-label={label} aria-orientation="vertical" aria-valuemin={min}
      tabIndex={0} className={"cr-width " + (rightEdge ? "right" : "left")} />
    {floating && <div ref={vertical} role="separator" aria-label={label} aria-orientation="horizontal" aria-valuemin={180} tabIndex={0} className="cr-height" />}
  </>;
}
