import type { WorkSummary } from "../../lib/art";

export type StackState = {
  id: string;
  workIds: string[];
  representative: WorkSummary;
  count: number;
};

export function exactPromptStacks(works: readonly WorkSummary[]): StackState[] {
  const stacks = new Map<string, StackState>();
  for (const work of works) {
    if (work.width <= 0 || work.height <= 0) continue;
    const prompt = work.prompt.normalize("NFC").trim();
    if (!prompt) continue;
    const id = `stack:${prompt}`;
    const stack = stacks.get(id);
    if (stack) {
      stack.workIds.push(work.id);
      stack.count = stack.workIds.length;
    } else {
      stacks.set(id, { id, workIds: [work.id], representative: work, count: 1 });
    }
  }
  return [...stacks.values()].filter(({ count }) => count > 1);
}
