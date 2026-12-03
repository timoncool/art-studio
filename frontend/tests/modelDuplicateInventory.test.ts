import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import MineGrid from "../src/components/models/MineGrid";
import { useAssets } from "../src/components/models/assetsStore";
import type { Asset } from "../src/lib/catalog";
import { catalog } from "../src/lib/catalogClient";
import i18n from "../src/lib/i18n";

vi.mock("../src/lib/api", async (original) => {
  const actual = await original<typeof import("../src/lib/api")>();
  return { ...actual, api: { ...actual.api, setupStatus: vi.fn().mockResolvedValue({ active: null }) } };
});

const asset = (id: string, patch: Partial<Asset>): Asset => ({
  id, name: "Style", kind: "lora", sub_kind: null, family: null, base: null, file: `models/lora/${id}.safetensors`,
  bytes: 50, sha256: "a".repeat(64), verified: true, origin: null, triggers: [], licence: null, description: null,
  installed_at: null, cover: false, examples: [], copies: [], problems: [], ...patch,
});

it("filters the installed index by digest without changing selections or calling delete or unload", async () => {
  const first = asset("first", { copies: ["models/lora/copy.safetensors", "models/lora/copy.safetensors"] });
  const sameName = asset("same-name", { sha256: "b".repeat(64) });
  const staged = asset("staged", {});
  const missing = asset("missing", { sha256: "", verified: false, problems: ["Unreadable"] });
  const later = asset("later", { name: "Second style", sha256: "c".repeat(64), bytes: 100, copies: ["models/lora/second-copy.safetensors"] });
  const otherFamily = asset("other-family", { family: "other", sha256: "d".repeat(64), copies: ["models/lora/other-copy.safetensors"] });
  const otherKind = asset("other-kind", { kind: "vae", sha256: "e".repeat(64), copies: ["models/vae/copy.safetensors"] });
  const initial = useAssets.getState();
  const fetch = vi.fn().mockRejectedValue(new Error("Unexpected HTTP request"));
  const deleteAsset = vi.spyOn(catalog, "deleteAsset");
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  i18n.addResourceBundle(i18n.language, "t", {
    models: { duplicates: "Duplicates", duplicateCopies_one: "{{count}} copy", duplicateCopies_other: "{{count}} copies" },
  }, true, true);

  const host = document.createElement("div");
  Object.defineProperty(host, "clientHeight", { value: 1000 });
  document.body.append(host);
  const root = createRoot(host);
  const tiles = () => [...host.querySelectorAll<HTMLButtonElement>("[data-tile]")];
  const tileIds = () => tiles().map((tile) => tile.dataset.tile);
  const render = (word: string) => act(async () => root.render(createElement(MineGrid, {
    families: [], word, scroller: { current: host }, chosen: { name: "Chosen", family: "chosen" },
    onReset: vi.fn(), say: vi.fn(), copy: vi.fn(),
  })));

  try {
    useAssets.setState({
      assets: [first, sameName, staged, missing, later, otherFamily, otherKind], phase: "ready",
      kind: "lora", fits: true, sort: "size", staged: [{ asset: staged, at: Date.now() }],
      chosen: [sameName.id], anchor: sameName.id,
    });
    await render("style");
    expect(tileIds()).toEqual(["asset:later", "asset:first", "asset:same-name", "asset:missing"]);
    expect(tiles().find((tile) => tile.dataset.tile === "asset:missing")?.querySelector('[aria-label="Unreadable"]')).not.toBeNull();

    const toggle = [...host.querySelectorAll("button")].find((button) => button.textContent === "Duplicates")!;
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(tileIds()).toEqual(["asset:later", "asset:first"]);
    for (const tile of tiles()) {
      const description = tile.getAttribute("aria-describedby");
      expect(document.getElementById(String(description))?.textContent).toBe("2 copies");
    }

    await render("second");
    expect(tileIds()).toEqual(["asset:later"]);
    await act(async () => toggle.click());
    await render("style");
    expect(tileIds()).toEqual(["asset:later", "asset:first", "asset:same-name", "asset:missing"]);
    expect(tiles().find((tile) => tile.dataset.tile === "asset:same-name")?.classList.contains("picked")).toBe(true);
    expect(useAssets.getState().anchor).toBe(sameName.id);
    expect(useAssets.getState().staged).toEqual([{ asset: staged, at: expect.any(Number) }]);
    expect(deleteAsset).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useAssets.setState(initial, true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
