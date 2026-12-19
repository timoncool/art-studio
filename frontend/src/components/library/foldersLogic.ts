import type { WorkSummary } from "../../lib/art";

export type ConceptFolder = {
  key: string;
  date: string;
  name: string;
  covers: string[];
  works: WorkSummary[];
};

const STOP = new Set([
  "the", "and", "for", "with", "from", "into", "over", "under", "that", "this", "are", "was", "were",
  "its", "his", "her", "their", "our", "you", "your", "who", "what", "when", "where", "while", "very",
  "high", "level", "description", "image", "photo", "picture", "photograph", "shot", "view", "close", "closeup",
]);

function tokensOf(prompt: string): Set<string> {
  const tokens = new Set<string>();
  for (const word of prompt.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (word.length >= 3 && !STOP.has(word)) tokens.add(word);
  }
  return tokens;
}

function dice(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let common = 0;
  for (const token of a) if (b.has(token)) common += 1;
  return (2 * common) / (a.size + b.size);
}

function dayOf(createdAt: number): string {
  const date = new Date(createdAt > 1e12 ? createdAt : createdAt * 1000);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function nameOf(prompt: string, fallback: string): string {
  const words = prompt.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return fallback;
  const short = words.slice(0, 6).join(" ");
  const name = short.length > 48 ? `${short.slice(0, 47).trimEnd()}…` : short;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Groups works by local day and, inside each day, by prompt concept similarity. */
export function buildFolders(works: WorkSummary[], fallback: string): ConceptFolder[] {
  const days = new Map<string, WorkSummary[]>();
  const ordered = [...works].sort((a, b) => b.created_at - a.created_at);
  for (const work of ordered) {
    const day = dayOf(work.created_at);
    const list = days.get(day);
    if (list) list.push(work);
    else days.set(day, [work]);
  }
  const folders: ConceptFolder[] = [];
  for (const [date, dayWorks] of days) {
    const clusters: { tokens: Set<string>; works: WorkSummary[] }[] = [];
    for (const work of dayWorks) {
      const tokens = tokensOf(work.prompt);
      let bestIndex = -1;
      let bestScore = 0;
      for (let index = 0; index < clusters.length; index += 1) {
        const score = dice(clusters[index].tokens, tokens);
        if (score > bestScore) {
          bestScore = score;
          bestIndex = index;
        }
      }
      if (bestIndex >= 0 && bestScore >= 0.5) {
        for (const token of tokens) clusters[bestIndex].tokens.add(token);
        clusters[bestIndex].works.push(work);
      } else {
        clusters.push({ tokens, works: [work] });
      }
    }
    clusters.forEach((cluster, index) => {
      folders.push({
        key: `${date}#${index}`,
        date,
        name: nameOf(cluster.works[0].prompt, fallback),
        covers: cluster.works.slice(0, 4).map((work) => work.id),
        works: cluster.works,
      });
    });
  }
  return folders;
}
