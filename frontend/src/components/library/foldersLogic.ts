import lexicon from "./folderLexicon.json";
import { parseCaption } from "../create/prompt/zones";
import type { WorkSummary } from "../../lib/art";

export type ConceptFolder = {
  key: string;
  date: string;
  name: string;
  covers: string[];
  works: WorkSummary[];
};

/** The folder is relative to works/. Keep server order and never infer a
 * directory from a work's creation time or prompt. */
export function diskFolders(works: WorkSummary[], unfiled: string, names: string[] = []): ConceptFolder[] {
  const byFolder = new Map<string, ConceptFolder>();
  const seen = new Set<string>();
  for (const work of works) {
    if (seen.has(work.id)) continue;
    seen.add(work.id);
    const folder = work.folder ?? "";
    let item = byFolder.get(folder);
    if (!item) {
      item = { key: "disk:" + folder, name: folder || unfiled, date: "", works: [], covers: [] };
      byFolder.set(folder, item);
    }
    item.works.push(work);
    if (item.covers.length < 4) item.covers.push(work.id);
  }
  for (const name of names) {
    if (name && !byFolder.has(name)) {
      byFolder.set(name, { key: "disk:" + name, name, date: "", works: [], covers: [] });
    }
  }
  return [...byFolder.values()];
}

const NO_MATCHES: readonly number[] = [];
const substitutions = Object.entries(lexicon.substitutions);
function normalizePrompt(text: string) {
  let value = text.normalize("NFKC").toLowerCase();
  for (const [from, to] of substitutions) value = value.replaceAll(from, to);
  return value;
}

const STOP = new Set(lexicon.stopWords.map(normalizePrompt));

export function conceptText(prompt: string): string {
  const trimmed = prompt.trim();
  if (!trimmed.startsWith("{")) return trimmed;
  const caption = parseCaption(trimmed);
  if (!caption) return trimmed;
  const layout = caption.compositional_deconstruction;
  return caption.high_level_description?.trim() ||
    [layout.background, ...layout.elements.flatMap(element => [element.desc, element.text])]
      .map(part => part?.trim()).filter(Boolean).join(" ").trim();
}

function tokensOf(prompt: string): Set<string> {
  const tokens = new Set<string>();
  for (const word of normalizePrompt(prompt).split(/[^\p{L}\p{N}]+/u)) {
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
  const ordered = [...new Map(works.map(work => [work.id, work])).values()]
    .sort((a, b) => b.created_at - a.created_at || (b.n ?? 0) - (a.n ?? 0) || a.id.localeCompare(b.id));
  for (const work of ordered) {
    const day = dayOf(work.created_at);
    const list = days.get(day);
    if (list) list.push(work);
    else days.set(day, [work]);
  }
  const folders: ConceptFolder[] = [];
  for (const [date, dayWorks] of days) {
    // A fixed representative prevents a long series of small variations from
    // diluting its own topic. The inverted index skips unrelated clusters.
    const clusters: { tokens: Set<string>; works: WorkSummary[]; name: string }[] = [];
    const byToken = new Map<string, number[]>();
    const exact = new Map<string, number>();
    for (const work of dayWorks) {
      const text = conceptText(work.prompt);
      const match = exact.get(text);
      if (match !== undefined) {
        clusters[match].works.push(work);
        continue;
      }
      const tokens = tokensOf(text);
      const candidates = new Set<number>();
      for (const token of tokens) for (const index of byToken.get(token) ?? NO_MATCHES) candidates.add(index);
      let bestIndex = -1;
      let bestScore = 0;
      for (const index of candidates) {
        const score = dice(clusters[index].tokens, tokens);
        if (score > bestScore || (score === bestScore && index < bestIndex)) {
          bestScore = score;
          bestIndex = index;
        }
      }
      if (bestIndex >= 0 && bestScore >= 0.5) {
        clusters[bestIndex].works.push(work);
        exact.set(text, bestIndex);
      } else {
        const next = clusters.length;
        clusters.push({ tokens, works: [work], name: nameOf(text, fallback) });
        if (text) exact.set(text, next);
        for (const token of tokens) {
          const entries = byToken.get(token);
          if (entries) entries.push(next);
          else byToken.set(token, [next]);
        }
      }
    }
    clusters.forEach((cluster) => {
      folders.push({
        key: `${date}#${cluster.works[0].id}`,
        date,
        name: cluster.name,
        covers: cluster.works.slice(0, 4).map((work) => work.id),
        works: cluster.works,
      });
    });
  }
  return folders;
}
