export type UpscaleSize = { width: number; height: number };

export type UpscaleDraft = {
  mode: "fast" | "detail" | "huge" | "upscaler";
  scale:
    | { kind: "factor"; factor: 1.5 | 2 | 4 }
    | { kind: "width"; width: number }
    | { kind: "size"; width: number; height: number }
    | { kind: "source_size"; width: number; height: number };
  model: string;
  upscaler?: string;
  strength: number;
  tile: number;
  overlap: number;
};

export type UpscaleRequest = {
  kind: "image_upscale";
  source_work: string;
  mode: UpscaleDraft["mode"];
  scale: UpscaleDraft["scale"];
  options?: { model: string; strength: number };
  upscaler_asset?: string;
  tile?: number;
  overlap?: number;
};

export type UpscaleRestore = { workId: string; draft: UpscaleDraft; partial: boolean };

const MAX_SIDE = 16_384;
const MAX_PIXELS = 64 * 1024 * 1024;
const MAX_TILES = 256;
const MAX_TILE_EDGE = 2048;
const MAX_U32 = 0xffff_ffff;
const DEFAULT_TILE = 512;
const DEFAULT_OVERLAP = 64;
const SAVED_FIELDS = new Set(["kind", "source_work", "operation", "source", "mode", "scale", "options", "upscaler_asset", "tile", "overlap"]);

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function isAdvancedUpscaleRecipe(value: unknown): value is Record<string, unknown> & { kind: "image_upscale" } {
  return record(value) && value.kind === "image_upscale";
}

function savedScale(value: unknown): UpscaleDraft["scale"] | null {
  if (!record(value)) return null;
  if (value.kind === "factor" && (value.factor === 1.5 || value.factor === 2 || value.factor === 4)) {
    return { kind: "factor", factor: value.factor };
  }
  if (typeof value.width !== "number" || !positiveU32(value.width)) return null;
  if (value.kind === "width") return { kind: "width", width: value.width };
  if ((value.kind === "size" || value.kind === "source_size") &&
    typeof value.height === "number" && positiveU32(value.height)) {
    return { kind: value.kind, width: value.width, height: value.height };
  }
  return null;
}

function hasUnrestoredOptions(options: Record<string, unknown>): boolean {
  return Object.entries(options).some(([key, value]) => {
    if (key === "model" || key === "strength" || value == null) return false;
    if (key === "prompt") return value !== "";
    if (key === "loras") return !Array.isArray(value) || value.length > 0;
    if (key === "raw") return !record(value) || Object.keys(value).length > 0;
    return true;
  });
}

/** Reads the persisted task fields the dialog can apply. Unsupported options must be disclosed. */
export function restoreUpscaleRecipe(value: unknown): UpscaleRestore | null {
  if (!isAdvancedUpscaleRecipe(value)) return null;
  const { source_work: workId, mode, scale: saved, options, upscaler_asset: upscalerAsset } = value;
  if (typeof workId !== "string" || !workId || workId !== workId.trim() ||
    (mode !== "fast" && mode !== "detail" && mode !== "huge" && mode !== "upscaler")) return null;
  if (value.operation != null && value.operation !== "upscale") return null;
  if (value.source != null && (!record(value.source) || value.source.work !== workId)) return null;
  const scale = savedScale(saved);
  if (!scale) return null;

  const tile = value.tile ?? DEFAULT_TILE;
  const overlap = value.overlap ?? DEFAULT_OVERLAP;
  if (mode === "huge") {
    if (typeof tile !== "number" || typeof overlap !== "number" || !validTileGeometry(tile, overlap)) return null;
  } else if (mode === "upscaler") {
    if ((value.tile != null) !== (value.overlap != null)) return null;
    if ((value.tile != null || value.overlap != null) &&
      (typeof tile !== "number" || typeof overlap !== "number" || !validTileGeometry(tile, overlap))) return null;
  } else if (value.tile != null || value.overlap != null) return null;
  if (mode === "upscaler") {
    if (options != null || typeof upscalerAsset !== "string" || !upscalerAsset.trim()) return null;
  } else if (upscalerAsset != null) return null;

  const partial = ((mode === "huge" || mode === "upscaler") && (value.tile == null || value.overlap == null)) ||
    Object.entries(value).some(([key, saved]) => !SAVED_FIELDS.has(key) && saved != null);
  const draft: UpscaleDraft = {
    mode, scale, model: "", upscaler: "", strength: 0.35,
    tile: typeof tile === "number" ? tile : DEFAULT_TILE, overlap: typeof overlap === "number" ? overlap : DEFAULT_OVERLAP,
  };
  if (mode === "fast") return options == null ? { workId, draft, partial } : null;
  if (mode === "upscaler") return { workId, draft: { ...draft, upscaler: (upscalerAsset ?? "").trim() }, partial };
  if (!record(options) || typeof options.model !== "string" || !options.model.trim() ||
    typeof options.strength !== "number" || !(options.strength > 0 && options.strength <= 1)) return null;
  return {
    workId,
    draft: { ...draft, model: options.model, strength: options.strength },
    partial: partial || hasUnrestoredOptions(options),
  };
}

function positiveU32(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= MAX_U32;
}

function bounded({ width, height }: UpscaleSize): boolean {
  return positiveU32(width) && positiveU32(height) && width <= MAX_SIDE && height <= MAX_SIDE && width * height <= MAX_PIXELS;
}

function targetSize(source: UpscaleSize, scale: Exclude<UpscaleDraft["scale"], { kind: "source_size" }>): UpscaleSize | undefined {
  const { width, height } = source;
  switch (scale.kind) {
    case "factor":
      if (scale.factor !== 1.5 && scale.factor !== 2 && scale.factor !== 4) return;
      return { width: width * scale.factor, height: height * scale.factor };
    case "width":
      if (!positiveU32(scale.width)) return;
      return { width: scale.width, height: height * scale.width / width };
    case "size":
      if (!positiveU32(scale.width) || !positiveU32(scale.height)) return;
      if (scale.width * height <= scale.height * width) {
        return { width: scale.width, height: height * scale.width / width };
      }
      return { width: width * scale.height / height, height: scale.height };
  }
}

function validTileGeometry(tile: number, overlap: number): boolean {
  return Number.isInteger(tile) && tile >= 1 && tile <= MAX_TILE_EDGE
    && Number.isInteger(overlap) && overlap >= 0 && overlap < tile;
}

function validTiles(size: UpscaleSize, tile: number, overlap: number): boolean {
  if (!validTileGeometry(tile, overlap)) return false;
  const count = (side: number) => 1 + Math.ceil(Math.max(0, side - tile) / (tile - overlap));
  const total = count(size.width) * count(size.height);
  const tilePixels = Math.min(size.width, tile) * Math.min(size.height, tile);
  return total <= MAX_TILES && total * tilePixels <= 2 * MAX_PIXELS;
}

type UpscaleError = "size" | "model" | "strength" | "tiles" | "upscaler";
const invalid = (error: UpscaleError): { error: UpscaleError } => ({ error });

export function planUpscale(
  source: { id: string; width: number; height: number },
  draft: UpscaleDraft,
  reference?: UpscaleSize,
): { request: UpscaleRequest; size: UpscaleSize } | { error: UpscaleError } {
  if (!bounded(source)) return invalid("size");
  const { scale } = draft;
  let size: UpscaleSize;
  if (scale.kind === "source_size") {
    if (!reference || !bounded(reference) || reference.width < source.width || reference.height < source.height ||
      scale.width !== reference.width || scale.height !== reference.height) return invalid("size");
    size = { width: reference.width, height: reference.height };
  } else {
    const target = targetSize(source, scale);
    if (!target) return invalid("size");
    size = { width: Math.max(1, Math.round(target.width)), height: Math.max(1, Math.round(target.height)) };
    if (!bounded(size) || size.width < source.width || size.height < source.height ||
      (size.width === source.width && size.height === source.height)) return invalid("size");
  }

  const request: UpscaleRequest = { kind: "image_upscale", source_work: source.id, mode: draft.mode, scale: draft.scale };
  if (draft.mode === "fast") return { request, size };
  if (draft.mode === "upscaler") {
    const upscaler = (draft.upscaler ?? "").trim();
    if (!upscaler) return invalid("upscaler");
    if (!validTiles(size, draft.tile, draft.overlap)) return invalid("tiles");
    request.upscaler_asset = upscaler;
    request.tile = draft.tile;
    request.overlap = draft.overlap;
    return { request, size };
  }
  if (!draft.model.trim()) return invalid("model");
  if (!(draft.strength > 0 && draft.strength <= 1)) return invalid("strength");
  request.options = { model: draft.model, strength: draft.strength };
  if (draft.mode === "huge") {
    if (!validTiles(size, draft.tile, draft.overlap)) return invalid("tiles");
    request.tile = draft.tile;
    request.overlap = draft.overlap;
  }
  return { request, size };
}
