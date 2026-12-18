import { ApiError, BASE, coded } from "../../lib/api";

const networkScopes = ["loopback", "internet"] as const;
const folderScopes = ["plugin_data", "projects_read"] as const;
type PermissionScopes = {
  network: Array<typeof networkScopes[number]>;
  folders: Array<typeof folderScopes[number]>;
  processes: boolean;
  gpu?: boolean;
};

export type InstalledPlugin = {
  approved_permissions?: PermissionScopes | null;
  manifest: { ui?: "none" | "declarative"; id: string; name: string; version: string; permissions: PermissionScopes; contributions?: string[] };
  sha256: string;
  enabled: boolean;
  blocked: boolean;
};

const marketplacePlatforms = ["windows-x86_64", "linux-x86_64", "macos-aarch64"] as const;
export type MarketplacePlatform = typeof marketplacePlatforms[number];

export type MarketplaceEntry = {
  manifest: Omit<InstalledPlugin["manifest"], "contributions"> & { author: string; platforms: MarketplacePlatform[] };
  description: string;
  stars: number;
  updated_at: string;
  tier: "community" | "verified";
  tags?: string[];
  screenshots?: string[];
  releases: { platform: MarketplacePlatform; size: number; sha256: string; asset_id: string }[];
};

type MarketplaceIndex = { schema_version: 1; entries: MarketplaceEntry[]; blocked_ids: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isPluginId(id: unknown): id is string {
  return typeof id === "string" && id.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id);
}

function isDigest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function isPlugin(value: unknown): value is InstalledPlugin {
  if (!isRecord(value) || !isRecord(value.manifest)) return false;
  const { id, name, version, permissions, contributions } = value.manifest;
  return isPluginId(id)
    && typeof name === "string" && !!name.trim() && typeof version === "string" && !!version
    && isDigest(value.sha256)
    && (contributions === undefined || (Array.isArray(contributions)
      && contributions.every((name: unknown) => typeof name === "string" && /^[a-z][a-z0-9_]*$/.test(name))
      && new Set(contributions).size === contributions.length))
    && typeof value.enabled === "boolean" && typeof value.blocked === "boolean" && isPermissions(permissions);
}

function isScopeList(value: unknown, allowed: readonly string[]): boolean {
  return Array.isArray(value) && value.every((scope: unknown) => typeof scope === "string" && allowed.includes(scope))
    && new Set(value).size === value.length;
}

function isPermissions(value: unknown): value is PermissionScopes {
  return isRecord(value) && Object.keys(value).every((key) => ["network", "folders", "processes", "gpu"].includes(key))
    && (!("gpu" in value) || typeof value.gpu === "boolean") && typeof value.processes === "boolean"
    && isScopeList(value.network, networkScopes) && isScopeList(value.folders, folderScopes);
}

function isMarketplaceRelease(value: unknown): value is MarketplaceEntry["releases"][number] {
  return isRecord(value) && marketplacePlatforms.some((platform) => platform === value.platform)
    && typeof value.size === "number" && Number.isInteger(value.size) && value.size > 0 && value.size <= 16 * 1024 * 1024
    && isDigest(value.sha256) && typeof value.asset_id === "string" && /^[a-z0-9-]{1,64}$/.test(value.asset_id);
}

function isScreenshotUrl(value: unknown): value is string {
  return typeof value === "string" && new TextEncoder().encode(value).length <= 2048
    && /^https:\/\/(?:raw|user-images)\.githubusercontent\.com\/[^?#]/.test(value)
    && !/[\p{White_Space}\p{Cc}\\]/u.test(value);
}

function isMarketplaceEntry(value: unknown): value is MarketplaceEntry {
  if (!isRecord(value) || !isRecord(value.manifest)) return false;
  const { id, name, author, version, permissions, platforms } = value.manifest;
  const { releases, tags, screenshots } = value;
  return isPluginId(id) && typeof name === "string" && !!name.trim() && typeof author === "string" && !!author.trim()
    && typeof version === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)
    && version.split(".").every((part) => Number(part) <= 0xffff_ffff)
    && isPermissions(permissions) && Array.isArray(platforms) && platforms.length > 0
    && isScopeList(platforms, marketplacePlatforms)
    && typeof value.description === "string" && typeof value.updated_at === "string"
    && typeof value.stars === "number" && Number.isSafeInteger(value.stars) && value.stars >= 0
    && (value.tier === "community" || value.tier === "verified")
    && (tags === undefined || (Array.isArray(tags) && tags.length <= 12
      && tags.every((tag: unknown) => isPluginId(tag) && tag.length <= 32) && new Set(tags).size === tags.length))
    && (screenshots === undefined || (Array.isArray(screenshots) && screenshots.length <= 8
      && screenshots.every(isScreenshotUrl) && new Set(screenshots).size === screenshots.length))
    && Array.isArray(releases) && releases.length === platforms.length && releases.every(isMarketplaceRelease)
    && releases.every(({ platform }) => platforms.includes(platform))
    && new Set(releases.map(({ platform }) => platform)).size === releases.length
    && new Set(releases.map(({ asset_id }) => asset_id)).size === releases.length;
}

async function marketplaceResponse(response: Response): Promise<MarketplaceIndex> {
  const reply = await coded<unknown>(response).catch((error: unknown) => {
    if (error instanceof SyntaxError) throw new ApiError("plugins_invalid_response", "");
    throw error;
  });
  if (!isRecord(reply) || reply.schema_version !== 1
    || !Array.isArray(reply.entries) || !reply.entries.every(isMarketplaceEntry)
    || new Set(reply.entries.map(({ manifest }) => manifest.id)).size !== reply.entries.length
    || !Array.isArray(reply.blocked_ids) || !reply.blocked_ids.every(isPluginId)
    || new Set(reply.blocked_ids).size !== reply.blocked_ids.length) {
    throw new ApiError("plugins_invalid_response", "");
  }
  return { schema_version: 1, entries: reply.entries, blocked_ids: reply.blocked_ids };
}

export async function cachedMarketplace(signal: AbortSignal): Promise<MarketplaceIndex> {
  return marketplaceResponse(await fetch(`${BASE}/plugins/marketplace`, { method: "GET", signal }));
}

export const marketplaceChanges = new EventTarget();

export async function importMarketplace(index: File, signature: File, signal: AbortSignal): Promise<MarketplaceIndex> {
  if (index.size > 1024 * 1024 || signature.size > 16 * 1024) throw new ApiError("plugins_invalid", "");
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const [indexBytes, signatureBytes] = await Promise.all([index.arrayBuffer(), signature.arrayBuffer()]);
  const response = await fetch(`${BASE}/plugins/marketplace/refresh`, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ index: decoder.decode(indexBytes), signature: decoder.decode(signatureBytes) }),
  });
  const imported = await marketplaceResponse(response);
  marketplaceChanges.dispatchEvent(new Event("refresh"));
  return imported;
}

// Only the registry action surface is owned by this host. Never mount plugin HTML.
export function canMountAction(current: InstalledPlugin, selected: InstalledPlugin): boolean {
  const manifest = current.manifest;
  if (manifest.id !== selected.manifest.id || current.sha256 !== selected.sha256 || !isDigest(current.sha256)
      || !current.enabled || current.blocked || !manifest.contributions?.length) return false;
  if (manifest.ui !== undefined && manifest.ui !== "declarative" && manifest.ui !== "none") return false;
  // The action itself needs the same grant as the host, even without a declarative UI.
  const granted = current.approved_permissions;
  const needed = manifest.permissions;
  return !!granted && isPermissions(granted) && isPermissions(needed) && granted.processes === needed.processes
    && !!granted.gpu === !!needed.gpu
    && (["network", "folders"] as const).every(key =>
      [...granted[key]].sort().join(",") === [...needed[key]].sort().join(","));
}

export async function invokePlugin(
  plugin: InstalledPlugin, contribution: string, args: Record<string, unknown>, signal: AbortSignal,
): Promise<unknown> {
  if (!canMountAction(plugin, plugin) || !plugin.manifest.contributions?.includes(contribution)) {
    throw new ApiError("plugins_approval_pin", "");
  }
  const response = await fetch(`${BASE}/plugins/${encodeURIComponent(plugin.manifest.id)}/invoke`, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ expected_sha256: plugin.sha256, contribution, arguments: args }),
  });
  return coded<unknown>(response);
}

export async function installedPlugins(signal: AbortSignal): Promise<InstalledPlugin[]> {
  const reply = await fetch(`${BASE}/plugins`, { method: "GET", signal }).then(coded<unknown>);
  if (!Array.isArray(reply) || !reply.every(isPlugin)
    || new Set(reply.map(({ manifest }) => manifest.id)).size !== reply.length) {
    throw new ApiError("plugins_invalid_response", "");
  }
  return reply;
}

export async function setPluginEnabled(plugin: InstalledPlugin, enabled: boolean, signal: AbortSignal): Promise<InstalledPlugin> {
  const { id, permissions } = plugin.manifest;
  const body = enabled ? { approved_permissions: permissions, expected_sha256: plugin.sha256 } : {};
  const action = enabled ? "enable" : "disable";
  const reply = await fetch(`${BASE}/plugins/${encodeURIComponent(id)}/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  }).then(coded<unknown>);
  if (!isPlugin(reply) || reply.manifest.id !== id || reply.enabled !== enabled
    || (enabled && (reply.blocked || reply.sha256 !== plugin.sha256))) {
    throw new ApiError("plugins_invalid_response", "");
  }
  return reply;
}
