import { describe, expect, it } from "vitest";
import { useCreate } from "../src/components/create/createStore";
import type { ModelCard } from "../src/lib/art";

const card = (id: string, multiple: number) => ({ id, size: { min_side: 256, max_side: 2048, multiple, max_pixels: 1024 * 1024 } }) as unknown as ModelCard;

describe("switching the model in the Create form", () => {
  const start = () => useCreate.setState({
    models: [card("fine", 16), card("coarse", 64)], modelId: "first", prompt: "a cat", negative: "blurry", steps: "30", seed: "7", count: 3, aspect: "16:9",
    exactSize: { width: 640, height: 480 },
  });

  it("keeps the prompt, the negative prompt, the steps, the seed, the count and an exact size the new model accepts", () => {
    start();
    useCreate.getState().set({ modelId: "fine" });
    expect(useCreate.getState()).toMatchObject({ modelId: "fine", prompt: "a cat", negative: "blurry", steps: "30", seed: "7", count: 3, aspect: "16:9", exactSize: { width: 640, height: 480 } });
  });

  it("drops an exact size the new model refuses and keeps the rest", () => {
    start();
    useCreate.getState().set({ modelId: "coarse" });
    expect(useCreate.getState()).toMatchObject({ modelId: "coarse", negative: "blurry", prompt: "a cat", exactSize: null });
  });

  it("drops the exact size when the aspect changes", () => {
    start();
    useCreate.getState().set({ aspect: "1:1" });
    expect(useCreate.getState().exactSize).toBeNull();
  });
});
