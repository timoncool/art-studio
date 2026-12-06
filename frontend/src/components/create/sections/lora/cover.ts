import { art, type Asset } from "../../../../lib/art";
import type { Media } from "../../../../lib/catalog";
import { familyCoverMedia } from "../../../../lib/familyCovers";

/** The cover of an installed LoRA as the Models screen's `Cover` takes it; falls back to the base family cover when uncached. */
export function coverOf(asset: Asset | undefined): Media | null {
  if (!asset) return null;
  if (!asset.cover) return familyCoverMedia(asset.family);
  return { url: art.assetCoverUrl(asset.id, true), preview_url: art.assetCoverUrl(asset.id), kind: "image", width: null, height: null, adult_level: asset.examples.length > 0 ? asset.examples[0].adult_level : 0 };
}
