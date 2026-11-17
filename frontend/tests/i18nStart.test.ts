import { afterEach, describe, expect, it, vi } from "vitest";

describe("the language module", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("makes no request when it is imported, and tells the service the language when asked", async () => {
    const asked = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal("fetch", asked);
    const { tellServerLanguage } = await import("../src/lib/i18n");
    expect(asked).not.toHaveBeenCalled();
    tellServerLanguage();
    expect(asked).toHaveBeenCalledTimes(1);
    const [path, init] = asked.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe("/settings/ui-lang");
    expect(init.method).toBe("PUT");
  });
});
