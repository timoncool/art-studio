import type { Media } from "./catalog";

const COVERS = import.meta.glob<string>("../assets/families/*.webp", { eager: true, import: "default" });

const BY_ID: Record<string, string> = Object.fromEntries(
  Object.entries(COVERS).map(([path, url]) => {
    const name = path.split("/").pop()?.replace(/\.webp$/, "") ?? "";
    return [name, url];
  }),
);

/** Static bundled SFW preview cover for a model family or set ID. */
export function familyCoverUrl(family?: string | null, id?: string | null): string | null {
  const candidates = [family, id].filter((one): one is string => Boolean(one));
  for (const key of candidates) {
    if (BY_ID[key]) return BY_ID[key];
  }
  for (const key of candidates) {
    const match = Object.keys(BY_ID).find((known) => key.startsWith(known) || known.startsWith(key));
    if (match) return BY_ID[match];
  }
  return null;
}

export function familyCoverMedia(family?: string | null, id?: string | null): Media | null {
  const url = familyCoverUrl(family, id);
  if (!url) return null;
  return { url, preview_url: url, width: 512, height: 384, kind: "image", adult_level: 0 };
}
