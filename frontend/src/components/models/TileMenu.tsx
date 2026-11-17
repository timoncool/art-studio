import { useEffect, useRef, type KeyboardEvent } from "react";
import type { LucideIcon } from "lucide-react";
import { useEscapeLayer } from "../../lib/escape";
import type { MenuAt } from "./modelsLogic";

export type MenuItem = { id: string; label: string; Icon: LucideIcon; run: () => void; danger?: boolean };

const WIDTH = 264;
const ROW = 32;
const PAD = 8;
const EDGE = 8;

/** The menu of a tile, opened with the right button or the menu key: the arrows walk it, Enter runs an action, Escape and a click outside close it, and the focus goes back to the tile. */
export default function TileMenu({ at, label, items, onClose }: { at: MenuAt; label: string; items: MenuItem[]; onClose: () => void }) {
  useEscapeLayer(onClose);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>("button")?.focus();
    const back = at.back;
    return () => { if (back?.isConnected) back.focus(); };
  }, [at]);

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
    const now = rows.indexOf(document.activeElement as HTMLElement);
    const to = event.key === "ArrowDown" ? (now + 1) % rows.length
      : event.key === "ArrowUp" ? (now - 1 + rows.length) % rows.length
      : event.key === "Home" ? 0
      : event.key === "End" ? rows.length - 1
      : null;
    if (event.key === "Tab") {
      event.preventDefault();
      onClose();
    }
    if (to === null) return;
    event.preventDefault();
    rows[to].focus();
  };
  const height = items.length * ROW + PAD * 2;
  const left = Math.max(EDGE, Math.min(at.x, window.innerWidth - WIDTH - EDGE));
  const top = Math.max(EDGE, Math.min(at.y, window.innerHeight - height - EDGE));

  return (
    <div className="md-menu-scrim" onClick={onClose} onContextMenu={(event) => { event.preventDefault(); onClose(); }}>
      <div ref={box} className="md-menu" role="menu" aria-label={label} style={{ left, top, width: WIDTH }} onKeyDown={onKey} onClick={(event) => event.stopPropagation()}>
        {items.map(({ id, label: words, Icon, run, danger }) => (
          <button key={id} type="button" role="menuitem" className={danger ? "danger" : ""} onClick={() => { onClose(); run(); }}>
            <Icon size={14} /><span>{words}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
