import { ApiError, BASE, coded } from "../../lib/api";

const networkScopes = ["loopback", "internet"] as const;
const folderScopes = ["plugin_data", "projects_read"] as const;
type PermissionScopes = {
  network: Array<typeof networkScopes[number]>;
  folders: Array<typeof folderScopes[number]>;
  processes: boolean;
};

export type InstalledPlugin = {
  manifest: { id: string; name: string; version: string; permissions: PermissionScopes };
  sha256: string;
  enabled: boolean;
  blocked: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isPlugin(value: unknown): value is InstalledPlugin {
  if (!isRecord(value) || !isRecord(value.manifest)) return false;
  const { id, name, version, permissions } = value.manifest;
  return typeof id === "string" && id.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)
    && typeof name === "string" && !!name.trim() && typeof version === "string" && !!version
    && typeof value.sha256 === "string" && value.sha256.length === 64 && /^[a-f0-9]+$/.test(value.sha256)
    && typeof value.enabled === "boolean" && typeof value.blocked === "boolean" && isPermissions(permissions);
}

function isScopeList(value: unknown, allowed: readonly string[]): boolean {
  return Array.isArray(value) && value.every((scope: unknown) => typeof scope === "string" && allowed.includes(scope))
    && new Set(value).size === value.length;
}

function isPermissions(value: unknown): value is PermissionScopes {
  return isRecord(value) && Object.keys(value).length === 3 && typeof value.processes === "boolean"
    && isScopeList(value.network, networkScopes) && isScopeList(value.folders, folderScopes);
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
