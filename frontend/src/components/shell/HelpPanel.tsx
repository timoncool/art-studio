import { useEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronRight, CircleHelp, Move, PanelRightClose, PictureInPicture2, Search, X } from "lucide-react";
import { useFrame } from "../../lib/frame";
import { CHECKED_ON, HELP_TOPICS, NVIDIA_DRIVER_FLOOR, searchHelp } from "../../lib/helpTopics";
import { keyLabel, useKeymap } from "../../lib/keyStore";
import { UNDO_MIN_MS } from "../../lib/undo";
import { useFloatable } from "../../lib/useFloatable";
import AboutBlocks from "./AboutBlocks";

const WIDTH = 360;

/** The help beside the work: a panel at the right edge that does not cover the picture, with a search over its topics;
 * everything it says is part of the program. Detached, it floats where it was left. */
export default function HelpPanel() {
  const { t } = useTranslation();
  const open = useFrame((s) => s.helpOpen);
  const topicId = useFrame((s) => s.helpTopic);
  const query = useFrame((s) => s.helpQuery);
  const { closeHelp, setHelpTopic, setHelpQuery } = useFrame.getState();
  const float = useFloatable("help", { x: window.innerWidth - WIDTH - 24, y: 72 });
  const search = useRef<HTMLInputElement>(null);
  const focus = useFrame((s) => s.helpFocus);
  useEffect(() => {
    if (!open || !focus) return;
    search.current?.focus();
    useFrame.getState().helpFocused();
  }, [open, focus]);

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
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    if (asked) setHelpQuery("");
    else if (shown) setHelpTopic(null);
    else closeHelp();
  };
  const icon = "grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--color-muted)] transition-colors hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)]";
  const body = (
    <>
      <div onPointerDown={float.floating ? float.onDragStart : undefined}
        className={`flex items-center gap-2 border-b border-[var(--color-border)] px-3 py-2.5 ${float.floating ? (float.dragging ? "cursor-grabbing" : "cursor-grab") : ""}`}>
        {float.floating ? <Move size={14} className="shrink-0 text-[var(--color-muted)]" /> : <CircleHelp size={16} className="shrink-0 text-[var(--color-accent)]" />}
        <h2 id="help-panel-title" className="min-w-0 flex-1 truncate text-[14px] font-semibold">{t("frame.help.title")}</h2>
        {float.floating
          ? <button type="button" onClick={float.dock} title={t("frame.help.dock")} aria-label={t("frame.help.dock")} className={icon}><PanelRightClose size={15} /></button>
          : <button type="button" onClick={float.pop} title={t("frame.help.detach")} aria-label={t("frame.help.detach")} className={icon}><PictureInPicture2 size={15} /></button>}
        <button type="button" onClick={closeHelp} title={t("frame.help.close")} aria-label={t("frame.help.close")} className={icon}><X size={15} /></button>
      </div>
      <div className="flex items-center gap-2 border-b border-[var(--color-border)] px-3 py-2">
        <Search size={14} className="shrink-0 text-[var(--color-muted)]" />
        <input ref={search} type="search" value={query} onChange={(event) => setHelpQuery(event.target.value)} placeholder={t("frame.help.search")} aria-label={t("frame.help.search")}
          className="min-w-0 flex-1 bg-transparent text-[13px] focus:outline-none" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {shown ? (
          <article aria-labelledby="help-topic-title">
            <button type="button" onClick={() => setHelpTopic(null)} className="mb-2 inline-flex items-center gap-1.5 rounded text-[12px] text-[var(--color-muted)] transition-colors hover:text-[var(--color-text)]"><ArrowLeft size={13} />{t("frame.help.back")}</button>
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
                <button type="button" onClick={() => { setHelpQuery(""); search.current?.focus(); }}
                  className="mt-3 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-1.5 text-[12px] text-[var(--color-text)] transition-colors hover:border-[var(--color-accent)]">{t("frame.help.clear")}</button>
              </div>
            ) : (
              <ul aria-label={t("frame.help.topics")} className="space-y-0.5">
                {found.map((entry) => (
                  <li key={entry.id}>
                    <button type="button" data-help-topic={entry.id} onClick={() => { setHelpQuery(""); setHelpTopic(entry.id); }}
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
  if (float.floating) {
    return (
      <section aria-labelledby="help-panel-title" data-help-panel="floating" onKeyDown={onKey} style={{ left: float.pos.x, top: float.pos.y, width: WIDTH }}
        className="glass-panel fixed z-50 flex max-h-[min(72vh,640px)] flex-col overflow-hidden rounded-xl">{body}</section>
    );
  }
  return (
    <aside aria-labelledby="help-panel-title" data-help-panel="docked" onKeyDown={onKey} style={{ width: WIDTH }}
      className="flex min-h-0 shrink-0 flex-col border-l border-[var(--color-border)] bg-[var(--color-surface)]">{body}</aside>
  );
}
