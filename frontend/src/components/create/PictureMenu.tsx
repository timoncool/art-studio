import { useTranslation } from "react-i18next";
import { Download, Ellipsis, Expand, ImagePlus, Maximize2, Pencil, Shuffle, SlidersHorizontal, TextCursorInput, Trash2, ZoomIn, type LucideIcon } from "lucide-react";
import type { MenuItemId } from "./feedLogic";
import { menuOf, runMenuItem } from "./pictureActions";
import { useMenu } from "./useMenu";

const ICONS: Record<MenuItemId, LucideIcon> = {
  edit: Pencil, upscale: Maximize2, extend: Expand, reference: ImagePlus, control: SlidersHorizontal,
  similar: Shuffle, prompt: TextCursorInput, open: ZoomIn, download: Download, remove: Trash2,
};

/** The menu of the picture on screen, in groups: Continue, Use as, Repeat, the rest. */
export default function PictureMenu({ work }: { work: string }) {
  const { t } = useTranslation();
  const { open, setOpen, box } = useMenu();
  return (
    <div className="cr-more" ref={box}>
      <button type="button" className="cr-icon" title={t("create.more")} aria-label={t("create.more")} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Ellipsis size={16} /></button>
      {open && (
        <div className="cr-menu" role="menu">
          {menuOf(work).map((group) => (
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
                    onClick={() => { setOpen(false); runMenuItem(item.id, work); }}
                  ><Icon size={15} />{t(`create.feed.menu.${item.id}`)}</button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
