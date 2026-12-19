/** Fit two symmetric side gutters or one bottom gutter, whichever leaves the
 * larger picture. Grow the tiles only into space the image cannot use. */
export function thumbLayout(width: number, height: number, ratio: number) {
  const gap = 16; // 4px focus padding on each edge + 8px clear of the image
  const minimum = Math.min(72, Math.max(60, Math.floor(width * 0.075)));
  const reserve = minimum + gap;
  const beside = Math.min(width - 2 * reserve, height * ratio);
  const below = Math.min(width, (height - reserve) * ratio);
  const bottom = below > beside;
  const space = bottom ? height - below / ratio : (width - beside) / 2;
  const tile = Math.max(48, Math.min(Math.floor(bottom ? width : height) - 8, 88, Math.max(minimum, Math.floor(space) - gap)));
  return { bottom, tile, gutter: tile + gap };
}
