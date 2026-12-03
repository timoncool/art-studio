import { ApiError, BASE, coded } from "../../lib/api";

export type InstalledPlugin = {
  manifest: { id: string; name: string; version: string };
  enabled: boolean;
  blocked: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isPlugin(value: unknown): value is InstalledPlugin {
  if (!isRecord(value) || !isRecord(value.manifest)) return false;
  const { id, name, version } = value.manifest;
  return typeof id === "string" && !!id && typeof name === "string" && !!name.trim()
    && typeof version === "string" && !!version && typeof value.enabled === "boolean" && typeof value.blocked === "boolean";
}

export async function installedPlugins(signal: AbortSignal): Promise<InstalledPlugin[]> {
  const reply = await fetch(`${BASE}/plugins`, { method: "GET", signal }).then(coded<unknown>);
  if (!Array.isArray(reply) || !reply.every(isPlugin)) throw new ApiError("plugins_invalid_response", "");
  return reply;
}
