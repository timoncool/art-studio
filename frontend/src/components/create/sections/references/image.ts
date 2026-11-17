import { PictureError, type Render } from "./logic";

/** The mid grey the margins of a picture set on a larger canvas are filled with: margins are not drawn. */
const MARGIN = "#808080";

/** Reads a picture of the studio's address into a bitmap; a read that fails for any reason is the code `picture_gone`. */
export async function bitmapOf(url: string): Promise<ImageBitmap> {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new PictureError("picture_gone");
    return await createImageBitmap(await response.blob());
  } catch (problem) {
    console.warn("[references] a picture could not be read:", problem);
    throw problem instanceof PictureError ? problem : new PictureError("picture_gone");
  }
}

/** Draws the planned part of the picture on its canvas at the output size and returns it as a PNG. */
export async function rendered(bitmap: ImageBitmap, plan: Extract<Render, { kind: "render" }>): Promise<Blob> {
  const surface = document.createElement("canvas");
  surface.width = plan.out.width;
  surface.height = plan.out.height;
  const pen = surface.getContext("2d");
  if (!pen) throw new PictureError("canvas_unavailable");
  pen.imageSmoothingQuality = "high";
  const scale = plan.out.width / plan.canvas.width;
  const drawnWidth = plan.from.width * scale;
  const drawnHeight = plan.from.height * scale;
  if (plan.canvas.width !== plan.from.width || plan.canvas.height !== plan.from.height) {
    pen.fillStyle = MARGIN;
    pen.fillRect(0, 0, surface.width, surface.height);
  }
  const left = (plan.out.width - drawnWidth) / 2;
  const top = (plan.out.height - drawnHeight) / 2;
  pen.drawImage(bitmap, plan.from.x, plan.from.y, plan.from.width, plan.from.height, left, top, drawnWidth, drawnHeight);
  return new Promise((resolve, reject) => {
    surface.toBlob((blob) => (blob ? resolve(blob) : reject(new PictureError("canvas_not_encoded"))), "image/png");
  });
}
