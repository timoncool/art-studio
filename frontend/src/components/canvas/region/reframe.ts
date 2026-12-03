import type { Sides, Size } from "../../../lib/art";

export function percentInsets({ width, height }: Size, percent: Sides): Sides | null {
  if (!Object.values(percent).every((value) => Number.isFinite(value) && value >= 0)) return null;
  const insets = {
    left: Math.round(width * percent.left / 100),
    right: Math.round(width * percent.right / 100),
    top: Math.round(height * percent.top / 100),
    bottom: Math.round(height * percent.bottom / 100),
  };
  return Object.values(insets).every(Number.isSafeInteger) ? insets : null;
}

export function aspectInsets({ width, height }: Size, aspect: string): Sides | null {
  const match = /^(\d+)\s*:\s*(\d+)$/.exec(aspect.trim());
  if (!match) return null;
  const ratioWidth = BigInt(match[1]);
  const ratioHeight = BigInt(match[2]);
  if (ratioWidth === 0n || ratioHeight === 0n) return null;

  const scaledWidth = BigInt(height) * ratioWidth;
  const scaledHeight = BigInt(width) * ratioHeight;
  const extraWidth = scaledWidth > scaledHeight ? Number((scaledWidth + ratioHeight - 1n) / ratioHeight) - width : 0;
  const extraHeight = scaledHeight > scaledWidth ? Number((scaledHeight + ratioWidth - 1n) / ratioWidth) - height : 0;
  if (!Number.isSafeInteger(extraWidth + width) || !Number.isSafeInteger(extraHeight + height)) return null;

  const left = Math.floor(extraWidth / 2);
  const top = Math.floor(extraHeight / 2);
  return { left, right: extraWidth - left, top, bottom: extraHeight - top };
}
