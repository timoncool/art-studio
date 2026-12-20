// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { syncCloud, routerKeyChanged } from "../src/lib/cloudSync";
import { getCoded, postCoded } from "../src/lib/api";
import { chooseOutputFolder, outputHeaders, validFolderName } from "../src/lib/outputFolder";
import { attachFamilies } from "../src/components/assistantEncoderLinks";
import type { FamilyView } from "../src/lib/families";

vi.mock("../src/lib/api", () => ({ getCoded: vi.fn(), postCoded: vi.fn() }));
const catalog = { configured: true, offline: false, refresh_needed: true, models: [] };
afterEach(() => { vi.resetAllMocks(); chooseOutputFolder(); });

it("collapses simultaneous discovery and only notifies once after a successful refresh", async () => {
  const updated = { ...catalog, refresh_needed: false, models: [{ model: "abc" }] };
  vi.mocked(getCoded).mockResolvedValueOnce(catalog).mockResolvedValueOnce(updated);
  const changes = vi.fn();
  window.addEventListener("art:cloud-models-changed", changes);
  try {
    expect(await Promise.all([syncCloud(), syncCloud()])).toEqual([updated, updated]);
    expect(postCoded).toHaveBeenCalledTimes(1);
    expect(postCoded).toHaveBeenCalledWith("/cloud/models/refresh", {});
    expect(changes).toHaveBeenCalledTimes(1);
  } finally { window.removeEventListener("art:cloud-models-changed", changes); }
});

it("does not fetch externally when offline, unconfigured or already up to date", async () => {
  for (const change of [{ offline: true }, { configured: false }, { refresh_needed: false }]) {
    vi.mocked(getCoded).mockResolvedValueOnce({ ...catalog, ...change });
    await syncCloud();
  }
  expect(postCoded).not.toHaveBeenCalled();
});

it("does not publish or fetch for a revoked key while an earlier read resolves", async () => {
  vi.mocked(getCoded).mockResolvedValueOnce(catalog);
  const pending = syncCloud();
  routerKeyChanged(false);
  await pending;
  expect(postCoded).not.toHaveBeenCalled();
});

it("preserves cached forms on a transient failure", async () => {
  vi.mocked(getCoded).mockResolvedValueOnce(catalog);
  vi.mocked(postCoded).mockRejectedValueOnce(new Error());
  expect(await syncCloud()).toEqual({ ...catalog, stale: true });
});

it("sends safe session folder names separately from the recipe", () => {
  expect(outputHeaders()).toEqual({});
  chooseOutputFolder("name:Новая папка");
  expect(outputHeaders()).toEqual({ "x-art-output-folder": "name:" + encodeURIComponent("Новая папка") });
  for (const bad of ["..", "/temp", "A:B", "CON.txt", "x.", ".hidden", "NUL", "a".repeat(65)]) {
    expect(validFolderName(bad)).toBe(false);
  }
  chooseOutputFolder("month");
  chooseOutputFolder("../bad");
  expect(outputHeaders()).toEqual({ "x-art-output-folder": "month" });
  chooseOutputFolder();
  expect(outputHeaders()).toEqual({});
});

it("matches the exact encoder file for all linked bundles on an older desktop host", () => {
  const encoder = { id: "shared:qwen-Q8.gguf", bytes: 200, name: "q", vision: true };
  const family = (id: string, bytes: number) => ({
    id, name: id, variants: [], slots: [{ choices: [{ file: "models/image/qwen-Q8.gguf",
      bytes, role: "text_encoder", name: "Qwen Q8", id: "encoder" }] }],
  } as unknown as FamilyView);
  const rows = attachFamilies([encoder], [family("A", 200), family("B", 200), family("C", 210)]);
  expect(rows[0]).toMatchObject({ name: "Qwen Q8", component: "encoder", families: [
    { id: "A", name: "A" }, { id: "B", name: "B" },
  ] });
});
