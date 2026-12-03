import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PluginsScreen from "../src/components/plugins/PluginsScreen";
import { cachedMarketplace, type MarketplacePlatform } from "../src/components/plugins/client";
import { BASE } from "../src/lib/api";
import en from "../src/locales/en.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const copy = {
  tab: "Marketplace",
  search: "Search cached plugins",
  sort: { label: "Sort by", name: "Name", stars: "Most stars", date: "Recently updated" },
  stars: "Stars",
  date: "Updated",
  tier: { label: "Tier", community: "Community", verified: "Verified" },
  platform: { label: "Release platforms", unknown: "Current platform unknown", incompatible: "No release for this platform" },
  empty: "No matching cached plugins.",
  unavailable: "Could not read the cached marketplace ({{code}}).",
  details: "Details for {{name}}",
};
const permissions = { network: ["loopback", "internet"], folders: ["plugin_data", "projects_read"], processes: true };
const sha256 = "a".repeat(64);
const local = { manifest: { id: "local", name: "Local tool", version: "1.0.0", permissions }, sha256, enabled: false, blocked: false };

function entry(id: string, name: string, author: string, description: string, stars: number, updated_at: string,
  tier: "community" | "verified", platform: MarketplacePlatform, version: string) {
  return {
    manifest: {
      schema_version: 1, id, name, author, version, repository: null, license: null, api_version: 1,
      platforms: [platform], requires_gpu: false, contributions: [], permissions,
      ui: "none", entrypoint: { command: "plugin.exe", args: [] },
    },
    description, stars, updated_at, tier, releases: [{ platform, size: 123, sha256, asset_id: id }],
  };
}

const index = {
  schema_version: 1,
  entries: [
    entry("alpha", "Alpha", "Jun", "Palette extraction", 12, "2026-12-02", "community", "windows-x86_64", "3.0.2"),
    entry("beta", "Beta", "Pablo", "Batch retouching", 2400, "2026-11-01", "verified", "linux-x86_64", "1.5.9"),
    entry("gamma", "Gamma", "Mona", "Texture sampler", 43, "2026-12-01", "community", "macos-aarch64", "2.1.0"),
  ],
  blocked_ids: ["beta"],
};

const screenshot = "https://raw.githubusercontent.com/owner/plugin/main/screenshot.png";
const uploadedScreenshot = "https://user-images.githubusercontent.com/123/screenshot.png";

const api = vi.fn<typeof fetch>();
const market = vi.fn<(signal: AbortSignal) => Promise<Response>>();
let root: Root;
let host: HTMLDivElement;

function response(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function deferredResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

function tab(label: string): HTMLAnchorElement {
  const match = [...host.querySelectorAll<HTMLAnchorElement>('[role="tab"]')].find((link) => link.textContent === label);
  if (!match) throw new Error(`Missing tab: ${label}`);
  return match;
}

function marketplace(): HTMLElement {
  return host.querySelector<HTMLElement>(`[aria-labelledby="${tab(copy.tab).id}"]`)!;
}

function names() {
  return [...marketplace().querySelectorAll("li h2")].map((heading) => heading.textContent);
}

async function mount() {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: { ...en, plugins: { marketplace: copy } } } } });
  await act(async () => root.render(createElement(I18nextProvider, { i18n, children: createElement(PluginsScreen) })));
}

beforeEach(() => {
  market.mockReset();
  api.mockReset().mockImplementation(async (input, init) => {
    if (init?.method !== "GET" || !init.signal) throw new Error("Unexpected marketplace test request");
    if (input === `${BASE}/plugins`) return response([local]);
    if (input === `${BASE}/plugins/marketplace`) return market(init.signal);
    throw new Error(`Unexpected URL: ${String(input)}`);
  });
  vi.stubGlobal("fetch", api);
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("cached plugin marketplace", () => {
  it("passes optional metadata through the client without adding it to old entries", async () => {
    const extended = {
      ...index,
      entries: [
        { ...index.entries[0], tags: ["color", "color-grading"], screenshots: [screenshot, uploadedScreenshot] },
        { ...index.entries[1], tags: ["batch"] },
        index.entries[2],
      ],
    };
    market.mockResolvedValueOnce(response(extended));
    await expect(cachedMarketplace(new AbortController().signal)).resolves.toStrictEqual(extended);
  });

  it.each([
    ["null tags", { tags: null }],
    ["invalid tag", { tags: ["bad tag"] }],
    ["duplicate tags", { tags: ["color", "color"] }],
    ["too many tags", { tags: Array.from({ length: 13 }, (_, i) => "tag-" + i) }],
    ["long tag", { tags: ["a".repeat(33)] }],
    ["non-array screenshots", { screenshots: screenshot }],
    ["duplicate screenshots", { screenshots: [screenshot, screenshot] }],
    ["forbidden screenshot scheme", { screenshots: ["data:image/png;base64,AAAA"] }],
    ["unlisted screenshot host", { screenshots: ["https://raw.githubusercontent.com.example.org/shot.png"] }],
    ["credentials in screenshot URL", { screenshots: ["https://raw.githubusercontent.com@example.org/shot.png"] }],
    ["explicit port in screenshot URL", { screenshots: ["https://raw.githubusercontent.com:443/shot.png"] }],
    ["control character in screenshot URL", { screenshots: [screenshot + "\n"] }],
    ["long screenshot URL in UTF-8", { screenshots: [screenshot + "я".repeat(1024)] }],
    ["too many screenshots", { screenshots: Array.from({ length: 9 }, (_, i) => screenshot + "?image=" + i) }],
  ] as const)("rejects %s in the client", async (_problem, metadata) => {
    market.mockResolvedValueOnce(response({ ...index, entries: [{ ...index.entries[0], ...metadata }] }));
    await expect(cachedMarketplace(new AbortController().signal)).rejects.toMatchObject({ code: "plugins_invalid_response" });
  });

  it("opens by keyboard, sorts and searches index metadata, and restores detail focus", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    market.mockResolvedValueOnce(response(index));
    await mount();
    const installed = tab(en.setup.installed);
    const browse = tab(copy.tab);
    installed.focus();
    await act(async () => installed.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(document.activeElement).toBe(browse);
    expect(market).not.toHaveBeenCalled();
    await act(async () => browse.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true })));
    expect(browse.getAttribute("aria-selected")).toBe("true");
    expect(api.mock.calls[1]).toEqual([`${BASE}/plugins/marketplace`, { method: "GET", signal: expect.any(AbortSignal) }]);
    expect(names()).toEqual(["Beta", "Gamma", "Alpha"]);
    const [beta, gamma, alpha] = marketplace().querySelectorAll("li");
    expect(beta.textContent).toContain("2,400");
    expect(beta.textContent).toContain("linux-x86_64");
    expect(beta.textContent).toContain("Verified");
    expect(beta.textContent).toContain(en.pluginRegistry.blocked);
    expect(beta.textContent).not.toContain(copy.platform.incompatible);
    expect(gamma.textContent).toContain(copy.platform.incompatible);
    expect(alpha.textContent).not.toContain(copy.platform.incompatible);
    expect(alpha.textContent).toContain("Dec 2, 2026");

    const sort = marketplace().querySelector("select")!;
    await act(async () => {
      sort.value = "date";
      sort.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(names()).toEqual(["Alpha", "Gamma", "Beta"]);

    const search = marketplace().querySelector("input")!;
    const setSearch = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, value);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await setSearch("PABLO");
    expect(names()).toEqual(["Beta"]);
    await setSearch("windows-x86_64");
    expect(names()).toEqual(["Alpha"]);
    await setSearch("made-up-tag");
    expect(marketplace().querySelector('[role="status"]')?.textContent).toBe(copy.empty);
    await setSearch("palETte extraction");
    const details = marketplace().querySelector<HTMLButtonElement>("li button")!;
    await act(async () => details.click());
    const dialog = marketplace().querySelector("dialog[open]")!;
    expect(dialog.querySelector("h2")?.textContent).toBe("Alpha");
    expect([...dialog.querySelectorAll("p span")].map((part) => part.textContent)).toEqual(["alpha", "3.0.2"]);
    expect([...dialog.querySelectorAll("dd li")].map((scope) => scope.textContent)).toEqual([
      "Loopback only", "Internet", "Plugin data folder", "Read projects", "Launch processes",
    ]);
    expect(document.activeElement).toBe(dialog.querySelector("button"));
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(marketplace().querySelector("dialog")).toBeNull();
    expect(document.activeElement).toBe(details);
    await act(async () => installed.click());
    expect(host.querySelector("[role=tabpanel]:not([hidden]) li")?.textContent).toContain("Local tool");
    expect(api).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["unavailable cache", () => response({ error: "plugins_marketplace_unavailable" }, 503), "plugins_marketplace_unavailable"],
    ["invalid schema", () => response({ ...index, schema_version: 2 }), "plugins_invalid_response"],
    ["invalid release", () => response({ ...index, entries: [{ ...index.entries[0], releases: [] }] }), "plugins_invalid_response"],
    ["invalid JSON", () => new Response("{"), "plugins_invalid_response"],
  ] as const)("shows a coded failure for %s without breaking Installed", async (_problem, reply, code) => {
    market.mockResolvedValueOnce(reply());
    await mount();
    await act(async () => tab(copy.tab).click());
    const alert = marketplace().querySelector('[role="alert"]');
    expect(alert?.getAttribute("data-error-code")).toBe(code);
    expect(alert?.textContent).toContain(code);
    expect(tab(copy.tab).getAttribute("aria-selected")).toBe("true");
    await act(async () => tab(en.setup.installed).click());
    expect(host.querySelector("[role=tabpanel]:not([hidden]) li")?.textContent).toContain("Local tool");
    expect(api).toHaveBeenCalledTimes(2);
  });

  it("ignores an aborted reply without replacing the active view or selected detail", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Unidentified platform");
    const stale = deferredResponse();
    const superseded = deferredResponse();
    market.mockReturnValueOnce(stale.promise).mockReturnValueOnce(superseded.promise).mockResolvedValueOnce(response(index));
    await mount();
    const browse = tab(copy.tab);
    const installed = tab(en.setup.installed);
    await act(async () => browse.click());
    await act(async () => installed.click());
    expect(market.mock.calls[0][0].aborted).toBe(true);
    await act(async () => stale.resolve(response(index)));
    expect(installed.getAttribute("aria-selected")).toBe("true");
    await act(async () => browse.click());
    await act(async () => installed.click());
    await act(async () => browse.click());
    expect(marketplace().textContent).toContain(copy.platform.unknown);
    await act(async () => marketplace().querySelector<HTMLButtonElement>("li button")!.click());
    await act(async () => superseded.resolve(response({ error: "plugins_marketplace_unavailable" }, 503)));
    expect(marketplace().querySelector('[role="alert"]')).toBeNull();
    expect(marketplace().querySelector("dialog h2")?.textContent).toBe("Beta");
    expect(names()).toEqual(["Beta", "Gamma", "Alpha"]);
  });
});
