import { getCoded, postCoded } from "./api";
import type { CloudForm } from "./cloudModels";

type Catalog = { models: CloudForm[]; configured: boolean; offline: boolean; refresh_needed: boolean };
export type Snapshot = Catalog & { stale?: boolean };
let revision = 0;
let pending: Promise<Snapshot> | undefined;

const read = async () => {
  const data = await getCoded<Catalog>("/cloud/models");
  if (!Array.isArray(data?.models)) throw new Error("cloud_catalog_invalid");
  return data;
};
const changed = () => window.dispatchEvent(new Event("art:cloud-models-changed"));

/** Discovery reads public schemas and the account's allowlist, never sends a prompt. */
export function syncCloud(force = false): Promise<Snapshot> {
  if (pending) return pending;
  const current = revision;
  const request = (async () => {
    const last = await read();
    if (revision !== current || !last.configured || last.offline || !(force || last.refresh_needed)) return last;
    try {
      await postCoded("/cloud/models/refresh", {});
      if (revision !== current) return last;
      const next = await read();
      if (revision === current) changed();
      return next;
    } catch {
      return { ...last, stale: true };
    }
  })();
  pending = request;
  const done = () => { if (pending === request) pending = undefined; };
  void request.then(done, done);
  return request;
}

export function routerKeyChanged(configured: boolean) {
  ++revision;
  pending = undefined;
  window.dispatchEvent(new Event("art:openrouter-changed"));
  changed();
  if (configured) void syncCloud(true).catch(() => {});
}
