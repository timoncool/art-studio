import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Keyboard, Search, Settings, X } from "lucide-react";
import { named } from "../../lib/a11y";
import { interceptEscape, useEscapeLayer } from "../../lib/escape";
import { actionName } from "../../lib/keyNames";
import { isLiveLayerFocus, MODAL, paletteOpeners, topModal } from "../../lib/modal";
import { openSettings } from "../../lib/settingsNav";
import { ACTIONS, AREAS, showKey } from "../../lib/keymap";
import { keyLabels, useKeymap } from "../../lib/keyStore";

/** The `?` list: every action of the studio with its keys now, by area, found by name or by key. */
export default function KeysList({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { overrides } = useKeymap();
  const [query, setQuery] = useState("");
  const dialog = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const returnTo = useRef<{ opener: HTMLElement | null } | null>(null);
  useEscapeLayer(onClose, true, true, dialog);
  useEffect(() => interceptEscape((event) => (
    event.repeat && dialog.current !== null && topModal(document) === dialog.current
  )), []);
  useLayoutEffect(() => {
    const surface = dialog.current;
    if (!surface) return;
    const foreground = topModal(document);
    if (!returnTo.current) {
      const paletteOpener = foreground ? paletteOpeners.get(foreground) : undefined;
      const opener = paletteOpener === undefined ? document.activeElement : paletteOpener;
      returnTo.current = { opener: isLiveLayerFocus(opener) ? opener : null };
    }
    const { opener } = returnTo.current;
    if (foreground === surface) search.current?.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      if ((active === document.body || surface.contains(active)) &&
          isLiveLayerFocus(opener) && opener.closest(MODAL) === topModal(document, surface)) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);
  const groups = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return AREAS.map((area) => ({
      area,
      rows: ACTIONS.filter((def) => def.area === area).map((def) => ({ def, name: actionName(t, def.id), keys: keyLabels(def.id, overrides) }))
        .filter((row) => words.every((word) => `${row.name} ${row.keys.join(" ")}`.toLowerCase().includes(word))),
    })).filter((group) => group.rows.length > 0);
  }, [overrides, query, t]);
  return (
    <div className="fixed inset-0 z-[60] grid place-items-center glass-scrim anim-fade" onClick={onClose}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="hotkeys-title" className="w-[min(92vw,560px)] max-h-[86vh] flex flex-col rounded-xl glass-panel anim-pop overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 px-4 py-3 border-b border-[var(--color-border)]">
          <Keyboard size={16} className="text-[var(--color-accent)]" />
          <span id="hotkeys-title" className="text-[14px] font-semibold">{t("hotkeys.title")}</span>
          <button type="button" onClick={() => { onClose(); openSettings("keys"); }} {...named(t("keys.edit"))} className="ml-auto text-[var(--color-muted)] hover:text-[var(--color-text)]"><Settings size={16} /></button>
          <button type="button" onClick={onClose} {...named(t("a11y.close"))} className="text-[var(--color-muted)] hover:text-[var(--color-text)]"><X size={16} /></button>
        </div>
        <div className="flex items-center gap-2 px-4 py-2 border-b border-[var(--color-border)]">
          <Search size={14} className="text-[var(--color-muted)]" />
          <input ref={search} data-modal-focus-entry value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("keys.search")} aria-label={t("keys.search")}
            className="flex-1 bg-transparent text-[13px] focus:outline-none" />
        </div>
        <div className="overflow-y-auto p-2">
          {groups.length === 0 && (
            <p className="px-3 py-2 text-[13px] text-[var(--color-muted)]">
              {t("keys.none", { query })}{" "}
              <button type="button" onClick={() => setQuery("")} className="underline hover:no-underline">{t("keys.resetFilter")}</button>
            </p>
          )}
          {groups.map(({ area, rows }) => (
            <section key={area} aria-label={t(`keys.area.${area}`)} className="mb-2">
              <h3 className="px-3 pt-2 pb-1 text-[11px] uppercase tracking-wide text-[var(--color-muted)]">{t(`keys.area.${area}`)}</h3>
              {rows.map(({ def, name, keys }) => (
                <div key={def.id} data-action={def.id} className="flex items-center justify-between gap-3 px-3 py-1.5 rounded-lg hover:bg-[var(--color-surface-2)] transition-colors">
                  <span className="text-[13px] text-[var(--color-text)]">{name}{!def.live && <span className="ml-2 text-[10px] text-[var(--color-muted)]">{t("keys.later")}</span>}</span>
                  <span className="flex flex-wrap justify-end gap-1 shrink-0">
                    {keys.length === 0 && <span className="text-[11px] text-[var(--color-muted)]">{t("keys.noKey")}</span>}
                    {keys.map((key) => <kbd key={key} className="mono text-[11px] px-2 py-0.5 rounded bg-[var(--color-surface-2)] border border-[var(--color-border)] text-[var(--color-muted)]">{key}</kbd>)}
                  </span>
                </div>
              ))}
            </section>
          ))}
          <div className="flex items-center justify-between px-3 py-1.5 text-[13px]">
            <span>{t("hotkeys.esc")}</span>
            <kbd className="mono text-[11px] px-2 py-0.5 rounded bg-[var(--color-surface-2)] border border-[var(--color-border)] text-[var(--color-muted)]">{showKey("Escape")}</kbd>
          </div>
        </div>
      </div>
    </div>
  );
}
