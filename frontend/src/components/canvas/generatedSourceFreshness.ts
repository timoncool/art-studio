export type GeneratedSourceContribution = Readonly<{
  id: string;
  sha256: string;
  visible: boolean;
  opacity: number;
}>;

export type GeneratedSourceReceipt = readonly GeneratedSourceContribution[];
export type GeneratedSourceFreshness = "untracked" | "fresh" | "stale";

type GeneratedLayerIdentity = Readonly<{ outputId: string; internalMaskId?: string }>;

function comparableContributions(
  receipt: GeneratedSourceReceipt | null | undefined,
  { outputId, internalMaskId }: GeneratedLayerIdentity,
): GeneratedSourceReceipt | null {
  if (!receipt) return null;
  const contributions: GeneratedSourceContribution[] = [];
  const ids = new Set<string>();
  for (const contribution of receipt) {
    const { id, sha256, visible, opacity } = contribution;
    if (id === outputId || id === internalMaskId) continue;
    if (!id || ids.has(id) || !sha256 || typeof visible !== "boolean" || !Number.isFinite(opacity)) return null;
    ids.add(id);
    contributions.push(contribution);
  }
  return contributions;
}

export function generatedSourceFreshness(
  original: GeneratedSourceReceipt | null | undefined,
  current: GeneratedSourceReceipt | null | undefined,
  generated: GeneratedLayerIdentity,
): GeneratedSourceFreshness {
  const before = comparableContributions(original, generated);
  const after = comparableContributions(current, generated);
  if (!before || !after) return "untracked";
  if (before.length !== after.length) return "stale";
  const unchanged = before.every(({ id, sha256, visible, opacity }, index) => {
    const current = after[index];
    return id === current.id && sha256 === current.sha256 &&
      visible === current.visible && opacity === current.opacity;
  });
  return unchanged ? "fresh" : "stale";
}
