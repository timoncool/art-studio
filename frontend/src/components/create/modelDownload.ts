import type { DownloadJob, SetupStatus } from "../../lib/api";
import type { ModelCard } from "../../lib/art";

export type InstallCard = Partial<Pick<ModelCard, "components" | "unavailable">>;

export type UnresolvedNeed = {
  kind: "unresolved";
  ids: [];
  issues: ({ reason: "status" | "components" } | { reason: "unknownPart" | "unknownSize"; id: string })[];
};

export type ModelNeed =
  | { kind: "ready"; ids: []; bytes: 0 }
  | { kind: "missing"; ids: string[]; requiredIds: string[]; total: number; bytes: number; space: number; vram: number }
  | UnresolvedNeed;

export function componentsOf(card: InstallCard): string[] {
  return Array.isArray(card.components) ? card.components : [];
}

export function isNotInstalled(card: Pick<ModelCard, "unavailable">): boolean {
  return card.unavailable?.code === "not_installed";
}

export function missingFor(card: InstallCard, status: Pick<SetupStatus, "components"> | null): ModelNeed {
  if (!status || !Array.isArray(status.components)) {
    return { kind: "unresolved", ids: [], issues: [{ reason: "status" }] };
  }
  if (!Array.isArray(card.components) || (card.components.length === 0 && card.unavailable?.code === "not_installed")) {
    return { kind: "unresolved", ids: [], issues: [{ reason: "components" }] };
  }
  const requiredIds = [...new Set(card.components)];
  const need: Extract<ModelNeed, { kind: "missing" }> = {
    kind: "missing", ids: [], requiredIds, total: 0, bytes: 0, space: 0, vram: 0,
  };
  const issues: UnresolvedNeed["issues"] = [];
  for (const id of requiredIds) {
    const part = status.components.find((c) => c.id === id);
    if (part?.installed === true) continue;
    if (!part || part.delivery !== "download") {
      issues.push({ reason: "unknownPart", id });
      continue;
    }
    if (!Number.isSafeInteger(part.size) || part.size <= 0 ||
      !Number.isSafeInteger(part.bytesOnDisk) || part.bytesOnDisk < 0 || part.bytesOnDisk > part.size ||
      !Number.isSafeInteger(part.spaceNeeded) || part.spaceNeeded < 0) {
      issues.push({ reason: "unknownSize", id });
      continue;
    }
    need.ids.push(id);
    need.total += part.size;
    need.bytes += part.size - part.bytesOnDisk;
    need.space += part.spaceNeeded;
    if (part.vram !== undefined) need.vram = Math.max(need.vram, part.vram);
  }
  if (issues.length > 0) return { kind: "unresolved", ids: [], issues };
  return need.ids.length > 0 ? need : { kind: "ready", ids: [], bytes: 0 };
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
export function jobOf(card: InstallCard, active: DownloadJob | null | undefined): DownloadJob | null {
  if (!active) return null;
  const own = componentsOf(card);
  return active.ids.some((id) => own.includes(id)) ? active : null;
}

export function percentOf(card: InstallCard, job: DownloadJob): number {
  const own = componentsOf(card);
  const parts = job.parts.filter((p) => own.includes(p.id));
  const total = parts.reduce((n, p) => n + p.total, 0);
  if (total > 0) return Math.min(100, (parts.reduce((n, p) => n + p.done, 0) / total) * 100);
  return job.total > 0 ? Math.min(100, (job.downloaded / job.total) * 100) : 0;
}
