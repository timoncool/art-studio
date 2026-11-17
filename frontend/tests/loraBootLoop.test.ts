import { describe, expect, it, vi } from "vitest";
import type { ModelCard } from "../src/lib/art";
import { problemsOf, SECTIONS } from "../src/components/create/sections";
import { useLora } from "../src/components/create/sections/lora/store";
import { start } from "../src/components/create/sections/lora/watch";

vi.mock("../src/components/create/sections/lora/watch", () => ({
  start: vi.fn(() => { throw new Error("chunk gone"); }),
}));

const krea = { id: "krea", name: "krea", family: "krea2", caps: { lora: true } } as unknown as ModelCard;

describe("the form drawing the LoRA row again and again", () => {
  it("does not start the host again by itself after a failure; only the retry does", async () => {
    const lora = SECTIONS.find((one) => one.id === "lora");
    if (!lora) throw new Error("the LoRA section is not found");
    lora.summary(krea);
    await vi.waitFor(() => expect(useLora.getState().bootError).toBe("chunk gone"));
    for (let draw = 0; draw < 5; draw++) {
      lora.summary(krea);
      await new Promise((done) => setTimeout(done, 5));
    }
    expect(start).toHaveBeenCalledTimes(1);
    problemsOf(krea).find((one) => one.id === "lora.host")?.fix?.run();
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
  });
});
