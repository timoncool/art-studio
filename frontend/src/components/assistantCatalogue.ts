import { useEffect, useEffectEvent, useState } from "react";
import { assistantApi, type RouterChatModel } from "../lib/assistant";

export type Filter = "all" | "vision" | "text";
export type Order = "popular" | "price" | "provider";
export type Catalog = { models: RouterChatModel[]; rankings_as_of?: string | null; error?: string };

export function useRouterCatalogue(active: boolean, version: number, loaded: (models: RouterChatModel[]) => void) {
  const notify = useEffectEvent(loaded);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ version: number; data: Catalog }>();
  const data = result?.version === version ? result.data : undefined;
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    assistantApi.routerModels(controller.signal).then(({ models, rankings_as_of }) => {
      if (controller.signal.aborted) return;
      setResult({ version, data: { models, rankings_as_of } });
      notify(models);
    }).catch((err) => {
      if (controller.signal.aborted) return;
      const error = err?.code === "assistant_restart" ? "restart" : err?.code === "offline" ? "offline" :
        ["openrouter_key_missing", "openrouter_key_rejected"].includes(err?.code) ? "missing" : "failed";
      setResult({ version, data: { models: [], error } });
    });
    return () => controller.abort();
  }, [active, retry, version]);
  return {
    data,
    reload: () => { setResult(undefined); setRetry(n => n + 1); },
  };
}

export function knownPrice(price: number | null): price is number {
  return price !== null && Number.isFinite(price) && price >= 0;
}

/** Weighted USD per million text tokens, for three input tokens per output token. */
export function typicalRate(model: RouterChatModel) {
  const { input_per_million: input, output_per_million: output } = model;
  return knownPrice(input) && knownPrice(output) ? (3 * input + output) / 4 : Infinity;
}

const rank = (m: RouterChatModel) => m.rank && m.rank > 0 ? m.rank : Infinity;
const byPopularity = (a: RouterChatModel, b: RouterChatModel) =>
  rank(a) - rank(b) || typicalRate(a) - typicalRate(b) || a.name.localeCompare(b.name);
const byPrice = (a: RouterChatModel, b: RouterChatModel) => typicalRate(a) - typicalRate(b) || byPopularity(a, b);

/** Prefer vision and popularity only among similarly priced, capable candidates.
 * An unranked catalogue can still be compared by price, never by its input order. */
export function recommendModel(models: RouterChatModel[], image: boolean) {
  const eligible = models.filter(m => m.tools && m.context_length >= 32000 && (!image || m.vision) && Number.isFinite(typicalRate(m)));
  const ranked = eligible.filter(m => Number.isFinite(rank(m)));
  const top = ranked.length ? ranked.sort(byPopularity).slice(0, 20) : eligible;
  if (!top.length) return undefined;
  const cheapest = Math.min(...top.map(typicalRate));
  return top.filter(m => typicalRate(m) <= cheapest * 1.25)
    .sort((a, b) => Number(b.vision) - Number(a.vision) || byPopularity(a, b))[0];
}

export function groupedModels(models: RouterChatModel[], query: string, filter: Filter, order: Order = "provider") {
  const groups = new Map<string, RouterChatModel[]>();
  const terms = query.trim().toLowerCase().split(/\s+/);
  for (const model of models) {
    if (filter !== "all" && model.vision !== (filter === "vision")) continue;
    const target = (model.id + " " + model.name).toLowerCase();
    if (!terms.every(term => target.includes(term))) continue;
    const provider = order === "provider" ? model.id.split("/")[0] : "";
    const rows = groups.get(provider) ?? [];
    rows.push(model);
    groups.set(provider, rows);
  }
  for (const rows of groups.values()) rows.sort(order === "price" ? byPrice : byPopularity);
  return Array.from(groups).sort(([a], [b]) => a.localeCompare(b));
}
