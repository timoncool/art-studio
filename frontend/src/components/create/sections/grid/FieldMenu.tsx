import { useEffect } from "react";
import { pageZoom } from "../../../../lib/uiScale";
import { useFieldMenu } from "./fieldMenuStore";
import "./grid.css";

/** The context menu of the form's controls: Compare values, and the resets the field's dot offers. */
export default function FieldMenu() {
  const at = useFieldMenu((s) => s.at);
  const close = useFieldMenu((s) => s.close);
  useEffect(() => {
    if (!at) return;
    const away = (event: MouseEvent) => { if (!(event.target as HTMLElement).closest(".gr-field-menu")) close(); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", close);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", escape); window.removeEventListener("blur", close); };
  }, [at, close]);
  if (!at) return null;
  const zoom = pageZoom();
  const left = Math.max(8, Math.min(at.x, window.innerWidth / zoom - 240));
  const top = Math.max(8, Math.min(at.y, window.innerHeight / zoom - 40 * at.items.length - 16));
  return (
    <div className="cr-menu cr-context gr-field-menu" role="menu" style={{ left, top }}>
      {at.items.map((item, index) => (
        <button key={item.label} type="button" role="menuitem" autoFocus={index === 0} onClick={() => { close(); item.run(); }}>{item.label}</button>
      ))}
    </div>
  );
}
