import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelCard } from "../src/lib/art";
import { problemsOf } from "../src/components/create/sections";
import { useCreate } from "../src/components/create/createStore";
import { useLora } from "../src/components/create/sections/lora/store";

vi.mock("../src/components/create/sections/lora/watch", () => ({ start: vi.fn() }));

const klein = { id: "klein", name: "Klein", family: "flux3-klein", caps: { lora: true } } as unknown as ModelCard;
const entry = (asset: string) => ({ asset, name: asset, family: "flux3-klein", base: null, triggers: [], weight: 1, enabled: true, autoOff: false });

afterEach(() => {
  useCreate.setState({ plan: { state: "idle" } });
  useLora.setState({ entries: [] });
});

describe("a LoRA the plan refuses", () => {
  it("is listed by the LoRA section with a fix that switches it off, and not again as a plain refusal", () => {
    useLora.setState({ entries: [entry("lora-a"), entry("lora-b")], phase: "ready", assets: [{ id: "lora-a" }, { id: "lora-b" }] as never });
    useCreate.setState({ plan: { state: "refused", text: "The LoRA lora-a does not fit Klein.", refusal: { code: "lora_not_matching", asset: "lora-a" } } });
    const found = problemsOf(klein).filter((one) => one.id.endsWith(".refused"));
    expect(found.map((one) => one.id)).toEqual(["lora.lora-a.refused"]);
    expect(found[0]).toMatchObject({ blocks: true, fix: { words: { key: "lora.fix.switchOff" } } });
    found[0].fix?.run();
    expect(useLora.getState().entries.find((one) => one.asset === "lora-a")?.enabled).toBe(false);
    expect(useLora.getState().entries.find((one) => one.asset === "lora-b")?.enabled).toBe(true);
  });

  it("takes a refusal of any kind that names a LoRA the window did not already hold against", () => {
    useLora.setState({ entries: [entry("lora-a")], phase: "ready", assets: [{ id: "lora-a" }] as never });
    useCreate.setState({ plan: { state: "refused", text: "The LoRA lora-a is not installed.", refusal: { code: "lora_not_installed", asset: "lora-a" } } });
    expect(problemsOf(klein).filter((one) => one.id.endsWith(".refused")).map((one) => one.id)).toEqual(["lora.lora-a.refused"]);
    // a LoRA the window already holds against (gone from the assets) keeps that problem alone
    useLora.setState({ assets: [] as never });
    expect(problemsOf(klein).map((one) => one.id)).toEqual(["lora.lora-a.missing"]);
  });

  it("says nothing when the refused LoRA is not on the stack any more", () => {
    useLora.setState({ entries: [entry("lora-b")], phase: "ready", assets: [{ id: "lora-b" }] as never });
    useCreate.setState({ plan: { state: "refused", text: "x", refusal: { code: "lora_not_applied", asset: "lora-a" } } });
    expect(problemsOf(klein).some((one) => one.id.endsWith(".refused"))).toBe(false);
  });
});
