import { afterEach, expect, it, vi } from "vitest";
import { installedPlugins, setPluginEnabled } from "../src/components/plugins/client";
import { BASE } from "../src/lib/api";

afterEach(() => vi.unstubAllGlobals());

it("keeps an incompatible plugin blocked without affecting an unrelated enabled plugin", async () => {
  const permissions = { network: [], folders: [], processes: false };
  const incompatible = {
    manifest: { id: "incompatible", name: "Incompatible", version: "1.0.0", api_version: 999, permissions },
    sha256: "a".repeat(64),
    enabled: false,
    blocked: true,
  };
  const unrelated = {
    manifest: { id: "unrelated", name: "Unrelated", version: "1.0.0", api_version: 1, permissions },
    sha256: "b".repeat(64),
    enabled: true,
    blocked: false,
  };
  const api = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([incompatible, unrelated]))
    .mockResolvedValueOnce(Response.json({ error: "plugins_blocked" }, { status: 403 }))
    .mockResolvedValueOnce(Response.json([incompatible, unrelated]));
  vi.stubGlobal("fetch", api);
  const { signal } = new AbortController();

  expect(await installedPlugins(signal)).toEqual([incompatible, unrelated]);
  await expect(setPluginEnabled(incompatible, true, signal)).rejects.toMatchObject({ code: "plugins_blocked" });
  expect(api).toHaveBeenNthCalledWith(2, `${BASE}/plugins/incompatible/enable`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ approved_permissions: permissions, expected_sha256: incompatible.sha256 }),
    signal,
  });
  expect(await installedPlugins(signal)).toEqual([incompatible, unrelated]);
  expect(api).toHaveBeenCalledTimes(3);
});
