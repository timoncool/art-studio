import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { SLOTS, differs, layoutList, slotKeys, snapshotOf, useLayouts } from "../../lib/layouts";

/** The layouts as tabs at the top of the section: the studio's own and the person's, the one in force selected, with a
 * dot when the panels differ from it. Saving, putting back and deleting stay in the Layout menu of the header. */
export default function LayoutTabs() {
  const { t } = useTranslation();
  const kept = useLayouts((s) => s.kept);
  const now = useLayouts((s) => s.now);
  const nowGeometry = useLayouts((s) => s.nowGeometry);
  const all = layoutList(kept, t("frame.layout.own"));
  if (all.length <= 1) return null;
  const active = all.find((layout) => layout.id === kept.active) ?? all[0];
  const saved = snapshotOf(kept, active.id);
  const changed = saved !== null && differs(saved.panels, now, saved.geometry, nowGeometry);
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const at = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    tabs[(at + step + tabs.length) % tabs.length].focus();
  };
  return (
    <div role="tablist" aria-label={t("frame.layout.group")} data-layout-tabs onKeyDown={move}
      className="-mt-2 mb-3 flex min-w-0 max-w-[70%] shrink-0 items-center gap-1 self-start overflow-x-auto">
      {all.map((layout, at) => {
        const on = layout.id === active.id;
        const keys = at < SLOTS ? ` (${slotKeys(at + 1)})` : "";
        const label = `${layout.name}${keys}${on && changed ? `, ${t("frame.layout.changed")}` : ""}`;
        return (
          <button key={layout.id} type="button" role="tab" aria-selected={on} tabIndex={on ? 0 : -1} title={label} aria-label={label}
            onClick={() => { if (!on) useLayouts.getState().apply(layout.id); }}
            className={`relative inline-flex h-7 min-w-0 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-[12px] transition-colors ${on ? "border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)]" : "border-transparent text-[var(--color-muted)] hover:text-[var(--color-text)]"}`}>
            <span className="max-w-[160px] truncate">{layout.name}</span>
            {on && changed && <span data-tab-changed className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-accent)]" />}
          </button>
        );
      })}
    </div>
  );
}
