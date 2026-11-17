import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HubError, refreshHub } from "../src/lib/studioHub";

const answer = (status: number, body: string) => vi.fn(async () => new Response(body, { status }));

afterEach(() => { vi.unstubAllGlobals(); });

describe("a refused hub route explains itself", () => {
  it("shows the service's text with the code in brackets", async () => {
    const detail = "The statistics box is not ticked, and nothing goes to the studios' hub until it is. Tick it in Settings, Privacy.";
    vi.stubGlobal("fetch", answer(409, JSON.stringify({ error: "statistics_off", code: "statistics_off", detail })));
    const refusal = await refreshHub().catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(HubError);
    expect((refusal as HubError).code).toBe("statistics_off");
    expect((refusal as HubError).message).toBe(`${detail} (statistics_off)`);
  });
  it("names the HTTP status as the code when the body is not JSON", async () => {
    vi.stubGlobal("fetch", answer(502, "bad gateway"));
    await expect(refreshHub()).rejects.toThrow("bad gateway (http_502)");
  });
  it("disables the refresh button and shows the reason while the hub is closed", () => {
    const section = readFileSync(join(import.meta.dirname, "..", "src", "components", "settings", "PrivacySection.tsx"), "utf8");
    expect(section).toContain("disabled={busy || !privacy || closed !== null}");
    expect(section).toContain("`${privacy.hub.detail} (${privacy.hub.code})`");
  });
});
