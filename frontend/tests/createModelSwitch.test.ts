import { describe, expect, it } from "vitest";
import { useCreate } from "../src/components/create/createStore";

describe("switching the model in the Create form", () => {
  it("keeps the prompt, the negative prompt, the steps, the seed and the count, and drops only the exact size", () => {
    useCreate.setState({ prompt: "a cat", negative: "blurry", steps: "30", seed: "7", count: 3, aspect: "16:9", exactSize: { width: 640, height: 480 } });
    useCreate.getState().set({ modelId: "other" });
    expect(useCreate.getState()).toMatchObject({ modelId: "other", prompt: "a cat", negative: "blurry", steps: "30", seed: "7", count: 3, aspect: "16:9", exactSize: null });
  });
});
