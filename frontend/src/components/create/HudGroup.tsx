import { Children, cloneElement, Fragment, isValidElement, useEffect, useState, type ReactNode } from "react";
import type { PanelId } from "./hudGeometry";

export type Order = {
  ids: readonly PanelId[];
  move: (from: PanelId, to: PanelId) => void;
};

const defaults: Record<"generation" | "edit", PanelId[]> = {
  generation: ["model", "quality", "extras"],
  edit: ["options", "layers", "history"],
};

/** Keep known sections in the user's order. Append new sections to older layouts. */
function readOrder(key: string, fallback: PanelId[]): PanelId[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(saved)) {
      const known = saved.filter((item): item is PanelId => fallback.includes(item));
      return [...new Set([...known, ...fallback])];
    }
  } catch { /* Non-persistent or damaged preferences, not an editor error. */ }
  return fallback;
}

export default function HudGroup({ group, children }: { group: keyof typeof defaults; children: ReactNode }) {
  const key = "art:hud3:order:" + group;
  const [ids, setIds] = useState(() => readOrder(key, defaults[group]));
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(ids)); }
    catch { /* Keep session order when storage is disabled. */ }
  }, [ids, key]);
  const move = (from: PanelId, to: PanelId) => {
    setIds(order => {
      const start = order.indexOf(from);
      const end = order.indexOf(to);
      if (start < 0 || end < 0 || start === end) return order;
      const next = order.slice();
      next.splice(start, 1);
      next.splice(end, 0, from);
      return next;
    });
  };
  const panels = new Map<PanelId, ReactNode>();
  const order = { ids, move };
  Children.forEach(children, child => {
    if (isValidElement<{ id: PanelId; order?: Order }>(child)) {
      panels.set(child.props.id, cloneElement(child, { order }));
    }
  });
  return <>{ids.map(id => <Fragment key={id}>{panels.get(id)}</Fragment>)}</>;
}
