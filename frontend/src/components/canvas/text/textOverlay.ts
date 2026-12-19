export const MIN_TEXT_BOX = 8;
export const TEXT_SIZE_RANGE = { min: 1, max: 512 } as const;

/** The style a scale handle produces: the box follows the pointer, the font keeps the ratio it had. */
export function scaledTextStyle(start: { boxWidth: number; size: number }, nextBoxWidth: number): { boxWidth: number; size: number } {
  const width = Math.max(MIN_TEXT_BOX, Math.round(Number.isFinite(nextBoxWidth) ? nextBoxWidth : start.boxWidth));
  const ratio = width / Math.max(1, start.boxWidth);
  const size = Math.min(TEXT_SIZE_RANGE.max, Math.max(TEXT_SIZE_RANGE.min, Math.round(start.size * ratio * 10) / 10));
  return { boxWidth: width, size };
}
