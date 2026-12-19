import type { WorkSummary } from "../../lib/art";
import { useCreate } from "./createStore";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArchiveX, Brush, Check, Copy, Star, Undo2, Columns2, Download, Ellipsis, Expand, FilePlus, Hash, ImagePlus, LayoutTemplate, Maximize2, Quote, Ruler, Search, Shuffle, SlidersHorizontal,
  TextCursorInput, Trash2, ZoomIn, Scan, type LucideIcon,
} from "lucide-react";
import { isPaletteOpen } from "../../lib/keyStore";
import { modalOpen } from "../../lib/modal";
import { pageZoom } from "../../lib/uiScale";
import { Tip } from "../Hint";
import type { MenuItemId } from "./feedLogic";
import { useFeed } from "./feedStore";
import { LaunchMenuItems } from "./LaunchParts";
import { menuOf, runMenuItem } from "./pictureActions";
import { useMenu } from "./useMenu";

const ICONS: Record<MenuItemId, LucideIcon> = {
  editor: Brush, newProject: FilePlus, upscale: Maximize2, extend: Expand, reference: ImagePlus, zones: Scan, control: SlidersHorizontal, template: LayoutTemplate,
  similar: Shuffle, prompt: TextCursorInput, promptOnly: Quote, seed: Hash, size: Ruler, compare: Columns2, gallery: Search, open: ZoomIn, copy: Copy, download: Download, remove: Trash2,
};

const TOOLBAR = new Set<MenuItemId>(["upscale", "extend", "reference", "zones", "compare", "open", "download"]);
const UNFINISHED_REASONS = new Set(["create.soon", "create.feed.stage5", "create.feed.stage6"]);

/** The groups of a picture's menu: Continue, Use as, Repeat, the rest. Unfinished stubs are hidden; where unavailable items are hidden, a group with none left goes too. */
function MenuGroups({ work, hideOff, done, repeat, gallery }: { work: string; gallery?: WorkSummary; hideOff: boolean; done: () => void; repeat?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <>
      {menuOf(work, gallery).map((group) => ({
        ...group,
        items: group.items.filter((item) => (!repeat || !TOOLBAR.has(item.id)) && (!item.reason || !UNFINISHED_REASONS.has(item.reason)) && (!hideOff || item.enabled)),
      })).filter((group) => group.items.length > 0).map((group) => (
        <div key={group.id} role="group" aria-label={t(`create.feed.group.${group.id}`)} className="cr-mgroup">
          <span className="cr-mkick">{t(`create.feed.group.${group.id}`)}</span>
          {group.items.map((item) => {
            const Icon = ICONS[item.id];
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className={item.id === "remove" ? "bad" : undefined}
                disabled={!item.enabled}
                title={item.reason ? t(item.reason as "create.soon") : undefined}
                onClick={() => { done(); runMenuItem(item.id, work, gallery); }}
              ><Icon size={15} />{t(`create.feed.menu.${item.id}`)}</button>
            );
          })}
          {group.id === "repeat" && repeat}
        </div>
      ))}
    </>
  );
}

/** The menu of the picture on screen, under its "More" button; what cannot be done is dimmed with its reason. */
export default function PictureMenu({ work }: { work: string }) {
  const { t } = useTranslation();
  const { open, setOpen, box, trigger } = useMenu();
  return (
    <div className="cr-more" ref={box}>
      <Tip text={t("create.more")}>
        <button type="button" ref={trigger} className="cr-icon" aria-label={t("create.more")} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Ellipsis size={16} /></button>
      </Tip>
      {open && (
        <div className="cr-menu" role="menu">
          <MenuGroups work={work} hideOff={false} done={() => setOpen(false)} repeat={<LaunchMenuItems work={work} onPick={() => setOpen(false)} />} />
        </div>
      )}
    </div>
  );
}

function GalleryReview({ work, done }: { work: WorkSummary; done: () => void }) {
  const { t } = useTranslation();
  const marks = useCreate(s => s.marks[work.id]) ?? work;
  return <div role="group" className="cr-mgroup">
    {(["disliked", "kept", "favorite"] as const).map(kind => {
      const Icon = kind === "favorite" ? Star : kind === "kept" ? Check : marks.disliked ? Undo2 : ArchiveX;
      const label = kind === "disliked" && marks.disliked ? t("libraryReview.restore") : t(`libraryReview.${kind}`);
      return <button key={kind} type="button" role="menuitemcheckbox" aria-checked={!!marks[kind]}
        onClick={() => { done(); void useCreate.getState().mark(work.id, kind); }}>
        <Icon size={15} />{label}
      </button>;
    })}
  </div>;
}

/** The same menu at the pointer after a right click on a cell, a batch thumbnail or the picture; what cannot be done is left out. */
export function PictureContext() {
  const context = useFeed((s) => s.context);
  const closeContext = useFeed((s) => s.closeContext);
  const menu = useRef<HTMLDivElement>(null);
  const opener = context?.gallery?.opener;
  const dismiss = () => {
    closeContext();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (!context) return;
    if (opener) menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    const away = (event: MouseEvent) => { if (!(event.target as HTMLElement).closest(".cr-context")) closeContext(); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || modalOpen() || isPaletteOpen()
        || useFeed.getState().context !== context) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeContext();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
    window.addEventListener("mousedown", away);
    // The pointer menu can own Escape even while the field or task rail keeps focus.
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", closeContext);
    return () => {
      window.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", closeContext);
    };
  }, [context, closeContext, opener]);
  if (!context) return null;
  const zoom = pageZoom();
  const left = Math.max(8, Math.min(context.x, window.innerWidth / zoom - 240));
  const top = Math.max(8, Math.min(context.y, window.innerHeight / zoom - 420));
  return (
    <div ref={menu} className="cr-menu cr-context" role="menu" style={{ left, top, zIndex: 60 }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
        if (event.key === "Tab") { closeContext(); return; }
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
        if (!buttons.length) return;
        const at = buttons.indexOf(event.target as HTMLButtonElement);
        const next = new Map([["ArrowDown", (at + 1) % buttons.length], ["ArrowUp", (at + buttons.length - 1) % buttons.length],
          ["Home", 0], ["End", buttons.length - 1]]).get(event.key);
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        buttons[next].focus();
      }}>
      {context.gallery && <GalleryReview work={context.gallery.summary} done={dismiss} />}
      <MenuGroups work={context.work} gallery={context.gallery?.summary} hideOff done={dismiss} />
    </div>
  );
}
