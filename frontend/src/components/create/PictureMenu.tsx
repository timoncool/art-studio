import { useLayoutEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Columns2, Download, Ellipsis, Expand, FilePlus, Hash, ImagePlus, LayoutTemplate, Maximize2, Pencil, Quote, Ruler, Search, Shuffle, SlidersHorizontal,
  TextCursorInput, Trash2, ZoomIn, type LucideIcon,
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
  edit: Pencil, newProject: FilePlus, upscale: Maximize2, extend: Expand, reference: ImagePlus, control: SlidersHorizontal, template: LayoutTemplate,
  similar: Shuffle, prompt: TextCursorInput, promptOnly: Quote, seed: Hash, size: Ruler, compare: Columns2, gallery: Search, open: ZoomIn, download: Download, remove: Trash2,
};

const TOOLBAR = new Set<MenuItemId>(["upscale", "extend", "reference", "compare", "open", "download"]);
const UNFINISHED_REASONS = new Set(["create.soon", "create.feed.stage5", "create.feed.stage6"]);

/** The groups of a picture's menu: Continue, Use as, Repeat, the rest. Unfinished stubs are hidden; where unavailable items are hidden, a group with none left goes too. */
function MenuGroups({ work, hideOff, done, repeat }: { work: string; hideOff: boolean; done: () => void; repeat?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <>
      {menuOf(work).map((group) => ({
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
                onClick={() => { done(); runMenuItem(item.id, work); }}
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

/** The same menu at the pointer after a right click on a cell, a batch thumbnail or the picture; what cannot be done is left out. */
export function PictureContext() {
  const context = useFeed((s) => s.context);
  const closeContext = useFeed((s) => s.closeContext);
  useLayoutEffect(() => {
    if (!context) return;
    const away = (event: MouseEvent) => { if (!(event.target as HTMLElement).closest(".cr-context")) closeContext(); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || modalOpen() || isPaletteOpen()
        || useFeed.getState().context !== context) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeContext();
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
  }, [context, closeContext]);
  if (!context) return null;
  const zoom = pageZoom();
  const left = Math.max(8, Math.min(context.x, window.innerWidth / zoom - 240));
  const top = Math.max(8, Math.min(context.y, window.innerHeight / zoom - 420));
  return (
    <div className="cr-menu cr-context" role="menu" style={{ left, top }}>
      <MenuGroups work={context.work} hideOff done={closeContext} />
    </div>
  );
}
