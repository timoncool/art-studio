import { expect, it } from "vitest";
import { appliedRows } from "../src/components/viewer/viewerLogic";
import { price } from "../src/lib/cloudTask";

it("only a reported charge appears on finished work, including actual zero", () => {
  const cost = (actual_microusd: unknown) => appliedRows({
    timings: { load_ms: 0, steps_ms: 45, decode_ms: 0 },
    origin: { settings: { actual_microusd, estimated_microusd: 90000 } },
  } as unknown as Parameters<typeof appliedRows>[0]).find(row => row.key === "cost")?.value;
  expect(price(Number(cost(18000)), "ru")).toBe("0,018");
  expect(cost(0)).toBe("0");
  for (const absent of [null, undefined, -1, "0.018", NaN]) expect(cost(absent)).toBeUndefined();
});
