import type { MouseEvent } from "react";
import { startTransfer } from "../../lib/transfers";
import { extensionOf } from "./feedLogic";

type ImageExport = {
  work?: string;
  original?: boolean;
  /** No extension for original files: use the actual media type returned. */
  name: string;
  source: string | (() => Promise<Blob>);
};

async function handOff({ name, source, original }: ImageExport) {
  let blob: Blob;
  if (typeof source === "string") {
    const response = await fetch(source);
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`.trim());
    blob = await response.blob();
  } else {
    blob = await source();
  }

  const mime = blob.type.split(";")[0].trim().toLowerCase();
  const extension = mime === "video/mp4" ? "mp4" : mime === "image/apng" ? "png" : extensionOf(mime);
  const expected = original ? null : name.split(".").pop();
  if (!blob.size || !extension || (expected && extension !== expected) || (!expected && extension === "mp4")) {
    throw new Error(`${blob.type || "?"} · ${blob.size} B`);
  }

  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  try {
    link.href = url;
    link.download = expected ? name : `${name}.${extension}`;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

/** Count browser hand-offs, never claim to observe a write to disk. */
export async function transferImages(files: readonly ImageExport[]) {
  const first = files[0];
  if (!first) return;
  const tx = startTransfer({ kind: "image", name: first.name, total: files.length,
    ...(files.length === 1 && first.work ? { work: first.work } : {}) });
  try {
    for (const [index, file] of files.entries()) {
      await handOff(file);
      tx.progress(index + 1);
    }
    tx.finish();
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") tx.cancel();
    else tx.fail(error instanceof Error ? error.message : String(error));
    throw error;
  }
}

/** Keep real links for keyboard navigation, copy-link and native context menus. */
export function transferLink(event: MouseEvent<HTMLAnchorElement>, work?: string) {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
  const link = event.currentTarget;
  const source = link.getAttribute("href");
  const name = link.download || work;
  if (!source || !name) return;
  event.preventDefault();
  // The global transfer panel receives the error even if the viewer closes.
  void transferImages([{ name, source, original: !link.download, ...(work ? { work } : {}) }]).catch(() => {});
}
