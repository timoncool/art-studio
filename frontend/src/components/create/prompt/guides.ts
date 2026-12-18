import type { PlanLine } from "../createStore";

/** The guide families: one text per family of the sets, in `create.guide.<family>`. */
export const GUIDE_FAMILIES = ["flux3", "qwen", "krea2", "ideogram4", "fibo2", "minimaxH3"] as const;
export type GuideFamily = (typeof GUIDE_FAMILIES)[number];

/** The guide of a service family id (`krea2-turbo`, `qwen-image-21-turbo`...); null for a family that has none. */
export function guideFamilyOf(family: string | undefined): GuideFamily | null {
  if (!family) return null;
  if (family.startsWith("flux3")) return "flux3";
  if (family.startsWith("qwen-image")) return "qwen";
  if (family.startsWith("krea2")) return "krea2";
  if (family.startsWith("ideogram4")) return "ideogram4";
  if (family.startsWith("fibo2")) return "fibo2";
  if (family.startsWith("minimax-h3")) return "minimaxH3";
  return null;
}

/** The families that read plain sentences; they share the advice on lettering, weights and several subjects. */
export const SENTENCE_FAMILIES: readonly GuideFamily[] = ["flux3", "qwen", "krea2"];

/** The parts of a guide in the order the reader needs them. */
export const GUIDE_PARTS = ["what", "form", "build", "avoid"] as const;

/** What the service's plan for the prompt in the field says about this computer, as the locale key that words it. */
export function hardwareKey(plan: PlanLine): { key: string; detail?: string } {
  switch (plan.state) {
    case "ok": return { key: plan.nativePlacement ? "create.guide.hw.idle" : plan.fit === "fits" ? "create.guide.hw.fits" : plan.fit === "with_offload" ? "create.guide.hw.offload" : "create.guide.hw.no" };
    case "asking": return { key: "create.guide.hw.asking" };
    case "refused": return { key: "create.guide.hw.refused", detail: plan.text };
    default: return { key: "create.guide.hw.idle" };
  }
}
