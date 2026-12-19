import { art } from "./art";

async function pngOf(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise((resolve, reject) => {
    canvas.toBlob((out) => (out ? resolve(out) : reject(new Error("image/png"))), "image/png");
  });
}

/** Puts the picture of a work on the clipboard as PNG, the only picture type every browser's clipboard takes. */
export async function copyWorkImage(work: string): Promise<void> {
  const answer = await fetch(art.fileUrl(work));
  if (!answer.ok) throw new Error(`${answer.status} ${answer.statusText}`);
  const blob = await answer.blob();
  if (!blob.size) throw new Error("empty picture");
  await navigator.clipboard.write([new ClipboardItem({ "image/png": await pngOf(blob) })]);
}
