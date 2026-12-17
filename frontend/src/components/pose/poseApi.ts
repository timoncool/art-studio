import { BASE, WINDOW_ID } from "../../lib/api";
import { ArtError } from "../../lib/art";

export type PosePreset = { id: string; label: string };
export type PosePoint = { x: number; y: number; z: number; confidence: number };
export type PoseSkeleton = {
  joints: Record<string, PosePoint>;
  left_hand: (PosePoint | null)[] | null;
  right_hand: (PosePoint | null)[] | null;
};
export type PoseScene = { width: number; height: number; people: PoseSkeleton[] };

export type PoseApi = {
  presets(signal: AbortSignal): Promise<PosePreset[]>;
  preset(id: string, signal: AbortSignal): Promise<PoseScene>;
  render(scene: PoseScene, signal: AbortSignal): Promise<Blob>;
};

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const range = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && value >= min && value <= max;
const validPoint = (value: unknown): value is PosePoint =>
  record(value) && [value.x, value.y, value.z].every(component => range(component, -8, 8))
  && range(value.confidence, 0, 1);
const validHand = (value: unknown) => value === null
  || Array.isArray(value) && value.length === 21 && value.every(point => point === null || validPoint(point));
const validSkeleton = (value: unknown): value is PoseSkeleton =>
  record(value) && record(value.joints) && Object.values(value.joints).every(validPoint)
  && validHand(value.left_hand) && validHand(value.right_hand);
const validDimension = (value: unknown) => range(value, 1, 2048) && Number.isInteger(value);
const validScene = (value: unknown): value is PoseScene =>
  record(value) && validDimension(value.width) && validDimension(value.height)
  && Array.isArray(value.people) && value.people.length >= 1 && value.people.length <= 4 && value.people.every(validSkeleton);

function validPresets(value: unknown): value is PosePreset[] {
  if (!Array.isArray(value)) return false;
  const ids = new Set<string>();
  return value.every(item => {
    if (!record(item) || !nonempty(item.id) || !nonempty(item.label) || ids.has(item.id)) return false;
    ids.add(item.id);
    return true;
  });
}

function badResponse(path: string, status: number): ArtError {
  return new ArtError("pose_bad_response", path, {}, {}, status);
}

async function request(path: string, signal: AbortSignal, accept: string, scene?: PoseScene): Promise<Response> {
  const headers = new Headers({ Accept: accept, "x-art-window": WINDOW_ID });
  if (scene) headers.set("Content-Type", "application/json");
  const init: RequestInit = { method: scene ? "POST" : "GET", headers, signal, body: scene ? JSON.stringify({ scene }) : undefined };
  let response: Response;
  try { response = await fetch(BASE + path, init); }
  catch {
    signal.throwIfAborted();
    throw new ArtError("pose_unavailable", "", {});
  }
  signal.throwIfAborted();
  if (!response.ok) {
    let refusal: unknown;
    if (response.headers.get("content-type")?.includes("json")) {
      try { refusal = await response.json(); }
      catch { signal.throwIfAborted(); }
    }
    const code = record(refusal) && nonempty(refusal.error) ? refusal.error : `http_${response.status}`;
    const detail = record(refusal) && nonempty(refusal.detail) ? refusal.detail : "";
    throw new ArtError(code, detail, { code }, {}, response.status);
  }
  return response;
}

async function readJson<T>(path: string, signal: AbortSignal, check: (value: unknown) => value is T): Promise<T> {
  const response = await request(path, signal, "application/json");
  if (!response.headers.get("content-type")?.includes("json")) throw badResponse(path, response.status);
  let value: unknown;
  try { value = await response.json(); }
  catch {
    signal.throwIfAborted();
    throw badResponse(path, response.status);
  }
  signal.throwIfAborted();
  if (!check(value)) throw badResponse(path, response.status);
  return value;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export const poseApi: PoseApi = {
  presets: signal => readJson("/pose/presets", signal, validPresets),
  preset: (id, signal) => readJson(`/pose/presets/${encodeURIComponent(id)}`, signal, validScene),
  async render(scene, signal) {
    const path = "/pose/render";
    const response = await request(path, signal, "image/png", scene);
    if (response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "image/png") {
      throw badResponse(path, response.status);
    }
    const blob = await response.blob();
    const prefix = new Uint8Array(await blob.slice(0, PNG_SIGNATURE.length).arrayBuffer());
    signal.throwIfAborted();
    if (blob.size <= PNG_SIGNATURE.length || !PNG_SIGNATURE.every((byte, i) => prefix[i] === byte)) {
      throw badResponse(path, response.status);
    }
    return blob;
  },
};
