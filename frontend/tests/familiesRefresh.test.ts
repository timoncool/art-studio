import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFamilies } from "../src/components/models/familiesStore";
import type { Overview } from "../src/lib/families";

const base = { families: [], sets: [], formats: [], free_bytes: 10_000, recommended_set: null, offline: false } as unknown as Overview;

function serve(refusal: { code: string; detail: string } | null) {
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    const path = new URL(url, "http://localhost").pathname;
    if (path === "/families/refresh" && init?.method === "POST") {
      return Promise.resolve(new Response(JSON.stringify({ error: "signature_mismatch", detail: "The catalogue from the network was not taken." }), { status: 422 }));
    }
    if (path === "/families") return Promise.resolve(new Response(JSON.stringify({ ...base, refused: refusal })));
    if (path === "/models") return Promise.resolve(new Response(JSON.stringify({ models: [] })));
    if (path === "/setup/status") return Promise.resolve(new Response(JSON.stringify({ components: [] })));
    return Promise.reject(new Error(`no service for ${path} in this test`));
  });
}

beforeEach(() => {
  useFamilies.setState({ overview: base, phase: "ready", installProblem: null, refreshing: false });
});
afterEach(() => vi.unstubAllGlobals());

describe("refreshing the catalogue", () => {
  it("says a refused catalogue under the catalogue's header, not in a general error", async () => {
    serve({ code: "signature_mismatch", detail: "the document is not signed with the program's key" });
    await useFamilies.getState().refresh();
    const state = useFamilies.getState();
    expect(state.overview?.refused?.code).toBe("signature_mismatch");
    expect(state.installProblem).toBeNull();
    expect(state.refreshing).toBe(false);
  });

  it("keeps the general error when the service names no refused catalogue", async () => {
    serve(null);
    await useFamilies.getState().refresh();
    expect(useFamilies.getState().installProblem).not.toBeNull();
  });
});
