import type { DownloadJob, SetupStatus } from "../../lib/api";
import type { ModelCard } from "../../lib/art";

export type ModelNeed = { ids: string[]; bytes: number };

// A card from an older service has no components: it is read as an empty list.
export function componentsOf(card: Pick<ModelCard, "components">): string[] {
  return Array.isArray(card.components) ? card.components : [];
}

export function isNotInstalled(card: Pick<ModelCard, "unavailable">): boolean {
  return card.unavailable?.code === "not_installed";
}

export function missingFor(card: Pick<ModelCard, "components">, status: Pick<SetupStatus, "components"> | null): ModelNeed {
  const need: ModelNeed = { ids: [], bytes: 0 };
  if (!status) return need;
  for (const id of componentsOf(card)) {
    const part = status.components.find((c) => c.id === id);
    if (!part || part.installed) continue;
    need.ids.push(id);
    need.bytes += Math.max(0, part.size - part.bytesOnDisk);
  }
  return need;
}

const KEYS = {
  engine_library_missing: "create.unavailable.engine_library_missing",
  engine_library_failed: "create.unavailable.engine_library_failed",
  engine_version_unknown: "create.unavailable.engine_version_unknown",
} as const;

export function unavailableKey(code: string): (typeof KEYS)[keyof typeof KEYS] | "create.unavailable.other" {
  return Object.hasOwn(KEYS, code) ? KEYS[code as keyof typeof KEYS] : "create.unavailable.other";
}

// The job that touches this card's components, if any.
export function jobOf(card: Pick<ModelCard, "components">, active: DownloadJob | null | undefined): DownloadJob | null {
  if (!active) return null;
  const own = componentsOf(card);
  return active.ids.some((id) => own.includes(id)) ? active : null;
}

export function percentOf(card: Pick<ModelCard, "components">, job: DownloadJob): number {
  const own = componentsOf(card);
  const parts = job.parts.filter((p) => own.includes(p.id));
  const total = parts.reduce((n, p) => n + p.total, 0);
  if (total > 0) return Math.min(100, (parts.reduce((n, p) => n + p.done, 0) / total) * 100);
  return job.total > 0 ? Math.min(100, (job.downloaded / job.total) * 100) : 0;
}
