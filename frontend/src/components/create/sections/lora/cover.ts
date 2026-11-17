import { art, type Asset } from "../../../../lib/art";
import type { Media } from "../../../../lib/catalog";

/** The cover of an installed LoRA as the Models screen's `Cover` takes it; the 18+ level is the first example's, as the cover has none of its own. */
export function coverOf(asset: Asset | undefined): Media | null {
  if (!asset || !asset.cover) return null;
  return { url: art.assetCoverUrl(asset.id, true), preview_url: art.assetCoverUrl(asset.id), kind: "image", width: null, height: null, adult_level: asset.examples.length > 0 ? asset.examples[0].adult_level : 0 };
}
