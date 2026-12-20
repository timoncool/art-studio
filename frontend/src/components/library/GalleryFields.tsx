import { useTranslation } from "react-i18next";
import { GALLERY_SIZES, storeGalleryPreferences as changePreferences, type GalleryPreferences } from "./galleryPreferences";

export default function GalleryFields({ preferences, hideBlur }: { preferences: GalleryPreferences; hideBlur?: boolean }) {
  const { t, i18n } = useTranslation();
  const number = new Intl.NumberFormat(i18n.language);
  return <>
    <label className="grid min-w-0 flex-1 basis-36 gap-1 text-xs">
      {t("library.gallery.size")}
      <select className="min-w-0 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-[var(--color-text)]" value={preferences.size} onChange={(event) => {
        const size = GALLERY_SIZES.find((option) => option === Number(event.currentTarget.value));
        if (size !== undefined) changePreferences({ ...preferences, size });
      }}>
        {GALLERY_SIZES.map((size) => <option key={size} value={size}>{number.format(size)}</option>)}
      </select>
    </label>
    <label className="grid min-w-0 flex-1 basis-36 gap-1 text-xs">
      {t("library.gallery.aspect")}
      <select className="min-w-0 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-[var(--color-text)]" value={preferences.aspect} onChange={(event) => {
        const aspect = event.currentTarget.value;
        if (aspect === "square" || aspect === "natural") changePreferences({ ...preferences, aspect });
      }}>
        <option value="square">{t("library.gallery.square")}</option>
        <option value="natural">{t("library.gallery.natural")}</option>
      </select>
    </label>
    {!hideBlur && <label className="grid min-w-0 flex-1 basis-36 gap-1 text-xs">
      {t("library.gallery.blurMature")}
      <select className="min-w-0 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-[var(--color-text)]" value={preferences.blurMature ? "on" : "off"} onChange={(event) => {
        changePreferences({ ...preferences, blurMature: event.currentTarget.value === "on" });
      }}>
        <option value="off">{t("library.gallery.blurOff")}</option>
        <option value="on">{t("library.gallery.blurOn")}</option>
      </select>
    </label>}
  </>;
}
