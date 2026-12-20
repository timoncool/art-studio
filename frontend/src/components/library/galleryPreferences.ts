import { useEffect, useState } from "react";

export const GALLERY_SIZES = [64, 96, 128, 192, 256, 512, 1024] as const;

export type GalleryPreferences = {
  size: (typeof GALLERY_SIZES)[number];
  aspect: "square" | "natural";
  blurMature: boolean;
  groupByPrompt?: boolean;
};

const STORAGE_KEY = "art-studio:galleryPreferences";
const DEFAULT: GalleryPreferences = { size: 192, aspect: "square", blurMature: false };
const THUMB_WIDTHS = [192, 384, 768, 1536];

export function storedGalleryPreferences(): GalleryPreferences {
  try {
    const kept = localStorage.getItem(STORAGE_KEY);
    if (kept === null) return DEFAULT;
    const value: unknown = JSON.parse(kept);
    if (value && typeof value === "object" && "size" in value && "aspect" in value) {
      const size = GALLERY_SIZES.find((option) => option === value.size);
      const aspect = value.aspect;
      if (size !== undefined && (aspect === "square" || aspect === "natural")) {
        return {
          size, aspect, blurMature: "blurMature" in value && value.blurMature === true,
          ...("groupByPrompt" in value && typeof value.groupByPrompt === "boolean" && { groupByPrompt: value.groupByPrompt }),
        };
      }
    }
    console.error("[ERROR] the stored gallery preferences are invalid");
  } catch (error) {
    console.error("[ERROR] the gallery preferences could not be read:", error);
  }
  return DEFAULT;
}

const GALLERY_CHANGED = "art:gallery-preferences";

export function useGalleryPreferences() {
  const [preferences, setPreferences] = useState(storedGalleryPreferences);
  useEffect(() => {
    const change = (event: Event) => setPreferences((event as CustomEvent<GalleryPreferences>).detail);
    window.addEventListener(GALLERY_CHANGED, change);
    return () => window.removeEventListener(GALLERY_CHANGED, change);
  }, []);
  return preferences;
}

export function storeGalleryPreferences(preferences: GalleryPreferences): void {
  window.dispatchEvent(new CustomEvent(GALLERY_CHANGED, { detail: preferences }));
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch (error) {
    console.error("[ERROR] the gallery preferences could not be kept:", error);
  }
}

export function galleryThumbWidth(size: GalleryPreferences["size"], dpr: number): number {
  return THUMB_WIDTHS.find((width) => width >= size * dpr) ?? 1536;
}
