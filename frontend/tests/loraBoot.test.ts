import { describe, expect, it, vi } from "vitest";
import type { ModelCard } from "../src/lib/art";
import { problemsOf } from "../src/components/create/sections";
import { useLora } from "../src/components/create/sections/lora/store";
import { start } from "../src/components/create/sections/lora/watch";

vi.mock("../src/components/create/sections/lora/watch", () => ({ start: vi.fn() }));

const krea = {
  id: "krea", name: "krea", family: "krea2", caps: { lora: true },
} as unknown as ModelCard;

describe("the start of the LoRA host", () => {
  it("keeps a failed start as a problem with a retry, and starts again on the retry", async () => {
    vi.mocked(start).mockImplementationOnce(() => { throw new Error("chunk gone"); });
    useLora.getState().boot();
    await vi.waitFor(() => expect(useLora.getState().bootError).toBe("chunk gone"));
    const found = problemsOf(krea).find((one) => one.id === "lora.host");
    expect(found).toMatchObject({ blocks: false });
    found?.fix?.run();
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(useLora.getState().bootError).toBeNull());
    expect(problemsOf(krea).some((one) => one.id === "lora.host")).toBe(false);
  });
});
