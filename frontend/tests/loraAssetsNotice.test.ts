import { afterEach, describe, expect, it, vi } from "vitest";
import { ASSETS_CHANGED, WORKS_CHANGED } from "../src/lib/mcpBridge";
import { useLora } from "../src/components/create/sections/lora/store";
import { start } from "../src/components/create/sections/lora/watch";

vi.mock("../src/components/create/sections/lora/host", () => ({ default: () => null }));

afterEach(() => vi.restoreAllMocks());

describe("the LoRA list of the form", () => {
  it("is read again on an assets notice, not on a works notice", async () => {
    const load = vi.fn(async () => {});
    useLora.setState({ load, loadRecent: vi.fn() } as unknown as Partial<ReturnType<typeof useLora.getState>>);
    start();
    const before = load.mock.calls.length;
    window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works" } }));
    expect(load.mock.calls.length).toBe(before);
    window.dispatchEvent(new CustomEvent(ASSETS_CHANGED, { detail: { changed: "assets" } }));
    expect(load.mock.calls.length).toBe(before + 1);
  });
});
