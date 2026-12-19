import { afterEach, describe, expect, it, vi } from "vitest";
import { art, type ModelCard, type Work } from "../src/lib/art";
import { useCreate } from "../src/components/create/createStore";
import { ideogramModelFor, openZonesForWork, useZonesTrigger, zonesAvailable } from "../src/components/create/prompt/zonesStore";

const card = (family: string, references: number) => ({
  family, id: family, unavailable: null, caps: { references }, size: { multiple: 16, min_side: 256, max_side: 2048, max_pixels: 4194304 },
}) as ModelCard;
const v4 = card("ideogram4", 0);
const v46 = card("ideogram4-6", 1);
const initial = useCreate.getState();
const triggers = useZonesTrigger.getState();
afterEach(() => {
  useCreate.setState(initial, true);
  useZonesTrigger.setState(triggers, true);
  vi.restoreAllMocks();
});

describe("Ideogram editor entry", () => {
  it("keeps an explicit 4.0 choice and otherwise prefers ready 4.6 for a photo", () => {
    expect(ideogramModelFor([v4, v46], v4.id)).toBe(v4);
    expect(ideogramModelFor([v4, v46], null)).toBe(v46);
    expect(zonesAvailable([{ ...v46, unavailable: { code: "missing", detail: "" } }, card("other", 1)])).toBe(false);
  });
  it("uses the original structured prompt instead of the rendered caption and never opens a stale work", async () => {
    const moveTo = vi.fn();
    const template = JSON.stringify({ compositional_deconstruction: { background: "sea", elements: [] } });
    const work = { id: "a", width: 1024, height: 1024, prompt: "sea", recipe: { template, model: v46.id } } as Work;
    vi.spyOn(art, "work").mockResolvedValue(work);
    useCreate.setState({ models: [v46], modelId: v46.id, moveTo });
    const slow = openZonesForWork("a");
    useZonesTrigger.getState().requestOpen(2);
    await slow;
    expect(moveTo).not.toHaveBeenCalled();
    expect(useZonesTrigger.getState().open?.focus).toBe(2);
    await openZonesForWork("a");
    expect(moveTo).toHaveBeenCalledWith(expect.objectContaining({ prompt: template, modelId: v46.id }), true);
    expect(useZonesTrigger.getState().open).toBeNull();
    expect(useZonesTrigger.getState().ask?.work.id).toBe("a");
  });
});
