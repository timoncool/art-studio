import type { DragEvent } from "react";
import i18n from "../../lib/i18n";

// A drop only redeems a local, single-use capability. Never accept a path,
// URL or serialized pixels from another tab's DataTransfer.
export const SNAPSHOT_DRAG = "application/x-art-snapshot";
type Source = { token: string; read: () => Promise<Blob> | Blob; owner: EventTarget };
let active: Source | undefined;

export function dragSnapshot(event: DragEvent, read: Source["read"]) {
  const token = crypto.randomUUID();
  event.dataTransfer.setData(SNAPSHOT_DRAG, token);
  event.dataTransfer.effectAllowed = "copy";
  active = { token, read, owner: event.currentTarget };
}

export function endSnapshotDrag(event: DragEvent) {
  if (active?.owner === event.currentTarget) active = undefined;
}

export async function resolveSnapshotDrag(token: string): Promise<Blob> {
  const source = active;
  if (!source || token !== source.token) throw new Error(i18n.t("create.launch.notPicture"));
  active = undefined;
  return source.read();
}
