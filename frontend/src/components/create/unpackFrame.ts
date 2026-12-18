export function unpackFrame(mime: string, bytes: Uint8Array, reuse?: ImageData): ImageData {
  const match = /^application\/octet-stream; width=(\d+); height=(\d+); channels=([134])$/i.exec(mime);
  if (!match) throw new Error("preview_header");
  const [, w, h, c] = match.map(Number);
  if (!w || !h || w * h * c !== bytes.length || bytes.length > 32 * 1024 * 1024) throw new Error("preview_size");
  const image = reuse?.width === w && reuse.height === h ? reuse : new ImageData(w, h);
  const rgba = image.data;
  if (c === 4) {
    rgba.set(bytes);
  } else if (c === 3) {
    for (let i = 0, j = 0; i < bytes.length; i += 3, j += 4) {
      rgba[j] = bytes[i];
      rgba[j + 1] = bytes[i + 1];
      rgba[j + 2] = bytes[i + 2];
      rgba[j + 3] = 255;
    }
  } else {
    for (let i = 0, j = 0; i < bytes.length; ++i, j += 4) {
      rgba[j] = rgba[j + 1] = rgba[j + 2] = bytes[i];
      rgba[j + 3] = 255;
    }
  }
  return image;
}
