import { BASE, WINDOW_ID } from "../../lib/api";
import { art, ArtError } from "../../lib/art";
import { ProjectChangedError, projectsApi } from "../../lib/projectsApi";
import type { CanvasNode, Descriptor, HistoryStep, MediaRef, StoredDocument, StoredHead } from "./canvasTypes";

const documentPath = (pid: string, id: string) => `/projects/${encodeURIComponent(pid)}/documents/${encodeURIComponent(id)}`;
const mediaPath = (pid: string, id: string, hash: string) => `${documentPath(pid, id)}/media/${encodeURIComponent(hash)}`;

type SaveDocument = { baseStep: string; document: Descriptor<MediaRef>; reason: "edit" | "clear" | "discard" };
type OpenDocument = { pid?: string } & ({ workId: string } | { oraBase64: string });
type Refused = { error?: string; detail?: string; revision?: number; changed_by?: string | null };
type WireDocument = Omit<StoredDocument, "steps" | "points"> & { steps: unknown; points: unknown };

const MAX_DATE_SECONDS = 8.64e12;
const MAX_HISTORY_STEPS = 64;
const MAX_RECOVERY_POINTS = 5;

export function canvasError(code: string, detail = code): ArtError {
  return new ArtError(code, detail, {});
}

async function refused(response: Response): Promise<never> {
  const isJson = response.headers.get("content-type")?.includes("json");
  let body: Refused | null = null;
  if (isJson) {
    try { body = await response.json() as Refused; }
    catch { throw canvasError(`http_${response.status}`, "invalid_error_response"); }
  }
  const detail = body?.detail ?? response.statusText;
  if (body?.error === "project_changed") throw new ProjectChangedError(detail, body.revision ?? 0, body.changed_by ?? null);
  throw canvasError(body?.error ?? `http_${response.status}`, detail);
}

async function send<T>(method: "GET" | "POST" | "PUT", path: string, body?: unknown, revision?: number): Promise<T> {
  const headers = new Headers({ "x-art-window": WINDOW_ID, Accept: "application/json" });
  if (body !== undefined) headers.set("Content-Type", "application/json");
  if (revision !== undefined) headers.set("x-project-rev", String(revision));
  const response = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!response.ok) return refused(response);
  if (!response.headers.get("content-type")?.includes("json")) throw canvasError("canvas_bad_response", path);
  try { return await response.json() as T; }
  catch { throw canvasError("canvas_bad_response", path); }
}

function validHead(value: StoredHead): StoredHead {
  if (!value || typeof value.pid !== "string" || typeof value.id !== "string" || typeof value.head !== "string"
    || !value.pid || !value.id || !value.head || !Number.isSafeInteger(value.revision) || value.revision < 0) {
    throw canvasError("canvas_bad_response", "head");
  }
  return value;
}

function isCanvasId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 40 && !/[^A-Za-z0-9]/.test(value);
}

function isMediaHash(value: unknown): value is string {
  return typeof value === "string" && value.length === 64 && !/[^0-9a-f]/.test(value);
}

function validNodes(nodes: CanvasNode[]): boolean {
  return Array.isArray(nodes) && nodes.every((node) => node && typeof node.name === "string" && typeof node.visible === "boolean"
    && typeof node.op === "string" && typeof node.opacity === "number" && node.opacity >= 0 && node.opacity <= 1
    && (node.kind === "layer" ? Number.isSafeInteger(node.x) && Number.isSafeInteger(node.y) && isMediaHash(node.png?.hash)
      : node.kind === "stack" && typeof node.isolated === "boolean" && validNodes(node.children)));
}

function readHistory(entries: unknown[], kind: "steps" | "points"): HistoryStep[] {
  return entries.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw canvasError("canvas_bad_response", "document");
    }
    const { id, parent, reason, at, preview, name } = entry as Record<string, unknown>;
    if (!isCanvasId(id) || (parent !== null && !isCanvasId(parent))
      || (reason !== "edit" && reason !== "clear" && reason !== "discard")
      || typeof at !== "number" || !Number.isSafeInteger(at) || at < 0 || at > MAX_DATE_SECONDS
      || !isMediaHash(preview)) {
      throw canvasError("canvas_bad_response", "document");
    }
    const step: HistoryStep = { id, parent, reason, timestamp: at, thumbnail: { hash: preview } };
    if (kind === "points" && (name === "clear" || name === "discard")) return { ...step, name };
    if (kind === "steps" && name === undefined) return step;
    throw canvasError("canvas_bad_response", "document");
  });
}

function validateHistoryLinks(history: HistoryStep[], head: string, active: string) {
  const parents = new Map(history.map(({ id, parent }) => [id, parent]));
  if (parents.size !== history.length || !parents.has(head) || !parents.has(active)) {
    throw canvasError("canvas_bad_response", "document");
  }
  const verified = new Set<string>();
  for (const id of parents.keys()) {
    const branch = new Set<string>();
    let ancestor: string | null = id;
    while (ancestor !== null && !verified.has(ancestor)) {
      const parent = parents.get(ancestor);
      if (parent === undefined || branch.has(ancestor)) {
        throw canvasError("canvas_bad_response", "document");
      }
      branch.add(ancestor);
      ancestor = parent;
    }
    for (const member of branch) verified.add(member);
  }
}

export const documentTools = ["document_open", "document_get", "document_save", "document_checkout", "document_media", "document_export"] as const;
export const canOpenCanvas = (tools: ReadonlySet<string> | null) =>
  tools !== null && documentTools.slice(0, -1).every((name) => tools.has(name));

export const documentApi = {
  async discover(): Promise<ReadonlySet<string>> {
    const path = "/mcp/status";
    const status = await send<{ document_tools?: unknown }>("GET", path);
    if (!status || typeof status !== "object" || Array.isArray(status)) {
      throw canvasError("canvas_bad_response", path);
    }
    const tools = status.document_tools;
    if (tools === undefined) return new Set();
    if (!Array.isArray(tools) || !tools.every((tool) => typeof tool === "string")) {
      throw canvasError("canvas_bad_response", path);
    }
    return new Set(tools);
  },
  async open(input: OpenDocument) {
    const body = "workId" in input ? { pid: input.pid, work_id: input.workId } : { pid: input.pid, ora_base64: input.oraBase64 };
    return validHead(await send<StoredHead>("POST", "/documents", body));
  },
  async get(pid: string, id: string, step?: string): Promise<StoredDocument> {
    const suffix = step === undefined ? "" : `?step=${encodeURIComponent(step)}`;
    const result = await send<WireDocument>("GET", documentPath(pid, id) + suffix);
    validHead(result);
    const { head, revision, active, document, steps: wireSteps, points: wirePoints } = result;
    if (result.pid !== pid || result.id !== id || !isCanvasId(pid) || !isCanvasId(id) || active !== (step ?? head)
      || !Array.isArray(wireSteps) || wireSteps.length === 0 || wireSteps.length > MAX_HISTORY_STEPS
      || !Array.isArray(wirePoints) || wirePoints.length > MAX_RECOVERY_POINTS
      || !document || !Number.isSafeInteger(document.width) || document.width < 1
      || !Number.isSafeInteger(document.height) || document.height < 1
      || !isMediaHash(document.merged?.hash) || !Array.isArray(document.work_ids) || !validNodes(document.stack)) {
      throw canvasError("canvas_bad_response", "document");
    }
    const steps = readHistory(wireSteps, "steps");
    const points = readHistory(wirePoints, "points");
    validateHistoryLinks([...steps, ...points], head, active);
    return { pid, id, head, revision, active, document, steps, points };
  },
  async save(pid: string, id: string, change: SaveDocument, revision: number) {
    return validHead(await send<StoredHead>("PUT", documentPath(pid, id), {
      base_step: change.baseStep, document: change.document, reason: change.reason, autosave: true,
    }, revision));
  },
  async checkout(pid: string, id: string, step: string, revision: number) {
    return validHead(await send<StoredHead>("POST", `${documentPath(pid, id)}/checkout`, { step }, revision));
  },
  mediaUrl: (pid: string, id: string, hash: string) => BASE + mediaPath(pid, id, hash),
  async media(pid: string, id: string, hash: string): Promise<Blob> {
    const response = await fetch(documentApi.mediaUrl(pid, id, hash), { headers: { "x-art-window": WINDOW_ID } });
    if (!response.ok) return refused(response);
    const blob = await response.blob();
    if (blob.type !== "image/png") throw canvasError("canvas_bad_response", "image/png");
    return blob;
  },
  exportOra: (pid: string, id: string, path: string, step?: string) =>
    send<{ path: string }>("POST", `${documentPath(pid, id)}/export`, { path, step }),
  async projectDocuments(pid: string): Promise<string[]> {
    const project = await projectsApi.get(pid) as Awaited<ReturnType<typeof projectsApi.get>> & { canvas?: Record<string, unknown> };
    if (project.id !== pid || (project.canvas !== undefined && (!project.canvas || typeof project.canvas !== "object" || Array.isArray(project.canvas)))) {
      throw canvasError("canvas_bad_response", "project.canvas");
    }
    return project.canvas === undefined ? [] : Object.keys(project.canvas);
  },
  async upload(png: Blob): Promise<MediaRef> {
    const input = await art.addInput(png);
    if (typeof input.id !== "string" || !input.id) throw canvasError("canvas_bad_response", "input.id");
    return { input_id: input.id };
  },
};
