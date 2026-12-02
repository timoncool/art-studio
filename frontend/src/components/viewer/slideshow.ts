export const SLIDE_INTERVAL_MS = 4000;

export function nextSlideId(items: readonly { id: string }[], currentId: string): string | null {
  const index = items.findIndex(({ id }) => id === currentId);
  return index < 0 ? null : items[index + 1]?.id ?? null;
}
