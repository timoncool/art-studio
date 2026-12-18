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
      const max = Math.max(min, Math.floor(room));
      const value = Math.max(min, Math.min(max, Math.round(px)));
      if (setWidth) panel.style.setProperty("--panel-w", value + "px");
      handle.setAttribute("aria-valuenow", String(value));
      handle.setAttribute("aria-valuemax", String(max));
    };
    const height = (px: number, setHeight = true) => {
      const room = (window.innerHeight - panel.getBoundingClientRect().top) / pageZoom() - 4;
      const value = Math.max(180, Math.min(room, Math.round(px)));
      if (setHeight) panel.style.setProperty("--panel-h", value + "px");
      bottom?.setAttribute("aria-valuenow", String(Math.round(value)));
      bottom?.setAttribute("aria-valuemax", String(Math.max(180, Math.round(room))));
    };
    const restore = () => {
      const w = Number(localStorage.getItem(key));
      const h = Number(localStorage.getItem(key + ":h"));
      if (Number.isFinite(w) && w > 0) width(w);
      else width(panel.offsetWidth, false);
      if (floating && Number.isFinite(h) && h > 0) height(h);
      else if (floating) height(panel.offsetHeight, false);
    };
    const save = () => {
      localStorage.setItem(key, String(panel.offsetWidth));
      if (floating) localStorage.setItem(key + ":h", String(panel.offsetHeight));
      panel.classList.remove("cr-sizing");
    };
    const keyboard = (event: KeyboardEvent) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      panel.classList.add("cr-sizing");
      width(event.key === "Home" ? min : event.key === "End" ? window.innerWidth / pageZoom() :
        panel.offsetWidth + (event.key === "ArrowRight" === rightEdge ? 16 : -16));
      save();
    };
    const keyboardHeight = (event: KeyboardEvent) => {
      if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      height(event.key === "Home" ? 180 : event.key === "End" ? window.innerHeight / pageZoom() :
        panel.offsetHeight + (event.key === "ArrowDown" ? 16 : -16));
      localStorage.setItem(key + ":h", String(panel.offsetHeight));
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
        end: save,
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
