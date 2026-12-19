export const GALLERY_SIZES = [64, 96, 128, 192, 256, 512, 1024] as const;

export type GalleryPreferences = {
  size: (typeof GALLERY_SIZES)[number];
  aspect: "square" | "natural";
  blurMature: boolean;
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
        return { size, aspect, blurMature: "blurMature" in value && value.blurMature === true };
      }
    }
    console.error("[ERROR] the stored gallery preferences are invalid");
  } catch (error) {
    console.error("[ERROR] the gallery preferences could not be read:", error);
  }
  return DEFAULT;
}

export function storeGalleryPreferences(preferences: GalleryPreferences): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch (error) {
    console.error("[ERROR] the gallery preferences could not be kept:", error);
  }
}

export function galleryThumbWidth(size: GalleryPreferences["size"], dpr: number): number {
  return THUMB_WIDTHS.find((width) => width >= size * dpr) ?? 1536;
}
