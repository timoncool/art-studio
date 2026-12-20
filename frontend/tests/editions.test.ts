import { expect, it } from "vitest";
import { editionKeywords, newestFirst } from "../src/components/models/editionIndex";
import models from "../../distribution/components-src/models.json";
import type { BaseGroup } from "../src/components/models/baseCatalog";
import type { Edition } from "../src/lib/families";

const editions: Record<string, Edition> = Object.fromEntries(models.families.map(f => [f.id, f.edition]));
const editionOf = (id: string) => editions[id];

it("orders published families, separates Ideograms and keeps unknown future entries", () => {
  const groups = ["unknown", "ideogram4", "ideogram4-6", "qwen-image-21"].map(id => ({ id, versions: [{ id, edition: editionOf(id) }] } as BaseGroup));
  expect(groups.sort(newestFirst).map(g => g.id)).toEqual(["ideogram4-6", "qwen-image-21", "ideogram4", "unknown"]);
  expect(editionOf("unknown")).toBeUndefined();
  expect(editionOf("ideogram4-6")!.weights[0].files).toEqual(["diffusion_models/ideogram_4.6_bf16.safetensors"]);
  expect(editionOf("ideogram4")!.weights[0].files).toHaveLength(2);
});

it("keeps precision variants and popular checkpoints searchable and separate from install plans", () => {
  const tokens = editionKeywords({ edition: editionOf("qwen-image-21-turbo") });
  expect(tokens).toContain("BF16");
  expect(tokens).toContain("INT8");
  expect(editionKeywords({ edition: editionOf("krea2-turbo") })).toContain("Muse");
  for (const id of Object.keys(editions)) {
    const item = editionOf(id)!;
    expect(Number.isFinite(Date.parse(item.published))).toBe(true);
    expect(item.billions).toBeGreaterThan(0);
    const names = new Set<string>();
    for (const w of item.weights) {
      expect(w.bytes).toBeGreaterThan(0);
      expect(w.files.length).toBeGreaterThan(0);
      for (const file of w.files) {
        const key = (w.repo ?? item.repo) + "/" + file;
        expect(names.has(key)).toBe(false);
        names.add(key);
        expect(file).toMatch(/\.safetensors$/);
        const shard = file.match(/-of-(\d+)\.safetensors$/);
        if (shard) expect(w.files.length).toBe(Number(shard[1]));
      }
    }
    for (const f of item.featured) {
      expect(f.downloads).toBeGreaterThan(0);
      expect(f.likes).toBeGreaterThan(0);
    }
  }
});
