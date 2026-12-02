import { BASE, WINDOW_ID } from "../../lib/api";
import { art, ArtError } from "../../lib/art";
import { ProjectChangedError, projectsApi } from "../../lib/projectsApi";
import type { CanvasNode, Descriptor, HistoryStep, MediaRef, StoredDocument, StoredHead } from "./canvasTypes";

const documentPath = (pid: string, id: string) => `/projects/${encodeURIComponent(pid)}/documents/${encodeURIComponent(id)}`;
const mediaPath = (pid: string, id: string, hash: string) => `${documentPath(pid, id)}/media/${encodeURIComponent(hash)}`;

type SaveDocument = { baseStep: string; document: Descriptor<MediaRef>; reason: "edit" | "clear" | "discard" };
type OpenDocument = { pid?: string } & ({ workId: string } | { oraBase64: string });
type Refused = { error?: string; detail?: string; revision?: number; changed_by?: string | null };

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

function validNodes(nodes: CanvasNode[]): boolean {
  return Array.isArray(nodes) && nodes.every((node) => node && typeof node.name === "string" && typeof node.visible === "boolean"
    && typeof node.op === "string" && typeof node.opacity === "number" && node.opacity >= 0 && node.opacity <= 1
    && (node.kind === "layer" ? Number.isSafeInteger(node.x) && Number.isSafeInteger(node.y) && typeof node.png?.hash === "string"
      : node.kind === "stack" && typeof node.isolated === "boolean" && validNodes(node.children)));
}

function validHistory(steps: HistoryStep[]): boolean {
  return Array.isArray(steps) && steps.every((step) => step && typeof step.id === "string" && step.id.length > 0
    && (step.parent === null || typeof step.parent === "string") && Number.isFinite(step.timestamp)
    && Math.abs(step.timestamp) <= 8.64e12 && typeof step.reason === "string"
    && (step.thumbnail == null || typeof step.thumbnail.hash === "string"));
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
    const result = await send<StoredDocument>("GET", documentPath(pid, id) + suffix);
    validHead(result);
    const doc = result.document;
    if (result.pid !== pid || result.id !== id || typeof result.active !== "string" || (step !== undefined && result.active !== step)
      || !validHistory(result.steps) || !validHistory(result.points) || !doc
      || !Number.isSafeInteger(doc.width) || doc.width < 1 || !Number.isSafeInteger(doc.height) || doc.height < 1
      || typeof doc.merged?.hash !== "string" || !Array.isArray(doc.work_ids) || !validNodes(doc.stack)) {
      throw canvasError("canvas_bad_response", "document");
    }
    return result;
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
