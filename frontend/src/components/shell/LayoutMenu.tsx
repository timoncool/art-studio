import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, LayoutPanelLeft, Plus, RotateCcw, Save, Trash2, TriangleAlert } from "lucide-react";
import { useStore } from "../../store";
import { useCommands, type Command } from "../../lib/commands";
import { useEscapeLayer } from "../../lib/escape";
import { BUILT_IN_ID, NAME_MAX, SLOTS, applyLayoutSlot, differs, layoutList, nameProblem, slotKeys, snapshotOf, useLayouts } from "../../lib/layouts";

const UNREADABLE_CODE = "layouts.unreadable";
const NOT_KEPT_CODE = "layouts.not_kept";

/** The layouts of the workplace in the header: the one in force with a dot when the panels differ from it, the list
 * to switch, and saving the panels as they are. With `words` false the button is its icon alone. */
export default function LayoutMenu({ words, hideSingle = false }: { words: boolean; hideSingle?: boolean }) {
  const { t } = useTranslation();
  const kept = useLayouts((s) => s.kept);
  const now = useLayouts((s) => s.now);
  const nowGeometry = useLayouts((s) => s.nowGeometry);
  const unreadable = useLayouts((s) => s.unreadable !== null);
  const notKept = useLayouts((s) => s.notKept);
  const { apply, saveAs, save, revert, remove, startOver, keepAgain } = useLayouts.getState();
  const trouble = unreadable ? `${t("frame.layout.unreadable")} (${UNREADABLE_CODE})` : notKept ? `${t("frame.layout.notKept")} (${NOT_KEPT_CODE})` : null;
  const troubleCode = unreadable ? UNREADABLE_CODE : notKept ? NOT_KEPT_CODE : null;
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (told.current === troubleCode) return;
    told.current = troubleCode;
    if (trouble) useStore.getState().pushActivity(trouble, "error");
  }, [trouble, troubleCode]);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [tried, setTried] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const nameId = useId();
  const problemId = useId();
  const close = () => { setOpen(false); setName(""); setTried(false); };
  useEscapeLayer(() => { close(); button.current?.focus(); }, open, false);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !button.current?.parentElement?.contains(event.target)) close();
    };
    window.addEventListener("pointerdown", outside);
    return () => window.removeEventListener("pointerdown", outside);
  }, [open]);

  const all = layoutList(kept, t("frame.layout.own"));
  const active = all.find((layout) => layout.id === kept.active) ?? all[0];
  const saved = snapshotOf(kept, active.id);
  const changed = saved !== null && differs(saved.panels, now, saved.geometry, nowGeometry);
  const own = active.id !== BUILT_IN_ID;
  const problem = nameProblem(kept, name);
  const add = () => {
    setTried(true);
    if (problem) return;
    saveAs(name);
    close();
  };

  const group = t("frame.layout.group");
  useCommands("layouts", [
    ...all.slice(0, SLOTS).map((layout, at): Command => ({ id: `frame.layout.slot.${at + 1}`, label: t("frame.layout.switch", { slot: at + 1, name: layout.name }), group, run: () => { applyLayoutSlot(at + 1); } })),
    ...all.slice(SLOTS).map((layout, at): Command => ({ id: `frame.layout.more.${layout.id}`, label: t("frame.layout.switch", { slot: SLOTS + at + 1, name: layout.name }), group, run: () => apply(layout.id) })),
    { id: "frame.layout.new", label: t("frame.layout.saveAs"), group, run: () => setOpen(true) },
    ...(unreadable ? [{ id: "frame.layout.startOver", label: t("frame.layout.startOver"), group, run: startOver }] : []),
    ...(!unreadable && notKept ? [{ id: "frame.layout.retry", label: t("frame.layout.retry"), group, run: keepAgain }] : []),
    { id: "frame.layout.revert", label: t("frame.layout.revert"), group, run: revert, disabled: !changed },
    ...(own ? [
      { id: "frame.layout.save", label: t("frame.layout.save", { name: active.name }), group, run: save, disabled: !changed },
      { id: "frame.layout.remove", label: t("frame.layout.remove", { name: active.name }), group, run: () => remove(active.id) },
    ] : []),
  ]);

  if (hideSingle && all.length === 1 && !open && !trouble) return null;
  const row = "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] text-[var(--color-text)] transition-colors hover:bg-[var(--color-surface-2)] disabled:opacity-45 disabled:hover:bg-transparent";
  const label = `${t("frame.layout.button")}: ${active.name}${changed ? `, ${t("frame.layout.changed")}` : ""}${trouble ? `. ${trouble}` : ""}`;
  return (
    <div className="relative shrink-0">
      <button ref={button} type="button" onClick={() => (open ? close() : setOpen(true))} aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label}
        className="relative inline-flex h-8 items-center gap-2 rounded-md px-2 text-[12px] text-[var(--color-muted)] transition-colors hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)]">
        <LayoutPanelLeft size={16} />
        {words && <span className="max-w-[140px] truncate">{active.name}</span>}
        {trouble ? <TriangleAlert data-layout-trouble size={13} className={`text-[var(--color-warn)] ${words ? "" : "absolute right-0.5 top-0.5"}`} />
          : changed && <span data-layout-changed className={`h-1.5 w-1.5 rounded-full bg-[var(--color-accent)] ${words ? "" : "absolute right-1 top-1"}`} />}
      </button>
      {open && (
        <div role="menu" aria-label={group} className="absolute left-0 top-full z-50 mt-1 w-72 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5 shadow-xl">
          {trouble && (
            <div role="alert" className="mb-1.5 rounded-md border border-[var(--color-warn)] px-2.5 py-2 text-[12px] leading-snug text-[var(--color-text)]">
              <p>{trouble}</p>
              <button type="button" onClick={unreadable ? startOver : keepAgain}
                  className="mt-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2.5 py-1 text-[12px] transition-colors hover:border-[var(--color-accent)]">{t(unreadable ? "frame.layout.startOver" : "frame.layout.retry")}</button>
            </div>
          )}
          {all.map((layout, at) => (
            <div key={layout.id} className="flex items-center gap-1">
              <button type="button" role="menuitemradio" aria-checked={layout.id === active.id} onClick={() => { apply(layout.id); close(); }} className={row}>
                <Check size={14} className={layout.id === active.id ? "text-[var(--color-accent)]" : "opacity-0"} />
                <span className="min-w-0 flex-1 truncate">{layout.name}</span>
                {at < SLOTS && <kbd className="mono text-[11px] text-[var(--color-muted)]">{slotKeys(at + 1)}</kbd>}
              </button>
              {layout.id !== BUILT_IN_ID && (
                <button type="button" onClick={() => remove(layout.id)} title={t("frame.layout.remove", { name: layout.name })} aria-label={t("frame.layout.remove", { name: layout.name })}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-[var(--color-muted)] transition-colors hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)]"><Trash2 size={14} /></button>
              )}
            </div>
          ))}
          <hr className="my-1.5 border-0 border-t border-[var(--color-border)]" />
          {own && <button type="button" role="menuitem" disabled={!changed} onClick={() => { save(); close(); }} className={row}><Save size={14} className="text-[var(--color-muted)]" />{t("frame.layout.save", { name: active.name })}</button>}
          <button type="button" role="menuitem" disabled={!changed} onClick={() => { revert(); close(); }} className={row}><RotateCcw size={14} className="text-[var(--color-muted)]" />{t("frame.layout.revert")}</button>
          <hr className="my-1.5 border-0 border-t border-[var(--color-border)]" />
          <form className="px-2.5 py-1.5" onSubmit={(event) => { event.preventDefault(); add(); }}>
            <label htmlFor={nameId} className="block text-[11px] text-[var(--color-muted)]">{t("frame.layout.saveAs")}</label>
            <div className="mt-1 flex gap-1.5">
              <input id={nameId} value={name} maxLength={NAME_MAX} onChange={(event) => setName(event.target.value)} placeholder={t("frame.layout.namePlaceholder")} aria-label={t("frame.layout.name")}
                aria-invalid={tried && problem !== null} aria-describedby={tried && problem ? problemId : undefined}
                className="min-w-0 flex-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2 py-1 text-[12px] focus:border-[var(--color-accent)] focus:outline-none" />
              <button type="submit" title={t("frame.layout.create")} aria-label={t("frame.layout.create")}
                className="grid h-7 w-8 shrink-0 place-items-center rounded-md bg-[var(--color-accent-fill)] text-[var(--color-on-accent)] transition hover:brightness-105"><Plus size={15} /></button>
            </div>
            {tried && problem && <p id={problemId} role="alert" className="mt-1.5 text-[11px] leading-snug text-[var(--color-warn)]">{t(problem === "empty" ? "frame.layout.nameEmpty" : "frame.layout.nameTaken")}</p>}
          </form>
        </div>
      )}
    </div>
  );
}
