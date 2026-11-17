import { describe, expect, it } from "vitest";
import { refusalOf, type Heard } from "../src/components/create/sections/lora/logic";

describe("a refusal that names one LoRA", () => {
  const heard: Heard[] = [
    { refusal: { code: "bad_request" }, text: "something else" },
    { refusal: { code: "lora_not_matching", asset: "lora-a" }, text: "The LoRA A does not fit." },
    { refusal: { code: "lora_not_applied", asset: "lora-b" }, text: null },
  ];

  it("is shown on the LoRA it names and on no other", () => {
    expect(refusalOf("lora-a", heard)).toBe("The LoRA A does not fit.");
    expect(refusalOf("lora-c", heard)).toBeNull();
  });

  it("falls back to its code when the service sent no words", () => {
    expect(refusalOf("lora-b", heard)).toBe("lora_not_applied");
  });

  it("ignores a refusal of another kind even when it names the asset", () => {
    expect(refusalOf("lora-d", [{ refusal: { code: "lora_wrong_family", asset: "lora-d" }, text: "wrong family" }])).toBeNull();
  });
});
