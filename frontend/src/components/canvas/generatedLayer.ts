import type { CompositeSourceHead } from "./canvasTypes";

export type GeneratedMedia = Readonly<{ id: string; sha256: string }>;
export type GeneratedSource = Readonly<{
  version: 1;
  workId: string;
  recipe: Readonly<Record<string, unknown>> & { seed: number };
  sourceHeads: readonly [CompositeSourceHead];
  mediaIds: Readonly<{ source: GeneratedMedia; mask?: GeneratedMedia }>;
}>;

export async function pngSha256(png: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await png.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
