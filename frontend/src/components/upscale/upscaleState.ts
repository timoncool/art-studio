export type UpscaleSize = { width: number; height: number };

export type UpscaleDraft = {
  mode: "fast" | "detail" | "huge";
  scale:
    | { kind: "factor"; factor: 1.5 | 2 | 4 }
    | { kind: "width"; width: number }
    | { kind: "size"; width: number; height: number };
  model: string;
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
  tile?: number;
  overlap?: number;
};

const MAX_SIDE = 16_384;
const MAX_PIXELS = 64 * 1024 * 1024;
const MAX_TILES = 256;
const MAX_TILE_EDGE = 2048;
const MAX_U32 = 0xffff_ffff;

function positiveU32(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= MAX_U32;
}

function bounded({ width, height }: UpscaleSize): boolean {
  return positiveU32(width) && positiveU32(height) && width <= MAX_SIDE && height <= MAX_SIDE && width * height <= MAX_PIXELS;
}

function targetSize(source: UpscaleSize, scale: UpscaleDraft["scale"]): UpscaleSize | undefined {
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

function validTiles(size: UpscaleSize, tile: number, overlap: number): boolean {
  if (!Number.isInteger(tile) || tile < 1 || tile > MAX_TILE_EDGE || !Number.isInteger(overlap) || overlap < 0 || overlap >= tile) {
    return false;
  }
  const count = (side: number) => 1 + Math.ceil(Math.max(0, side - tile) / (tile - overlap));
  const total = count(size.width) * count(size.height);
  const tilePixels = Math.min(size.width, tile) * Math.min(size.height, tile);
  return total <= MAX_TILES && total * tilePixels <= 2 * MAX_PIXELS;
}

type UpscaleError = "size" | "model" | "strength" | "tiles";
const invalid = (error: UpscaleError): { error: UpscaleError } => ({ error });

export function planUpscale(
  source: { id: string; width: number; height: number },
  draft: UpscaleDraft,
): { request: UpscaleRequest; size: UpscaleSize } | { error: UpscaleError } {
  if (!bounded(source)) return invalid("size");
  const target = targetSize(source, draft.scale);
  if (!target) return invalid("size");
  const size = { width: Math.max(1, Math.round(target.width)), height: Math.max(1, Math.round(target.height)) };
  if (!bounded(size) || size.width < source.width || size.height < source.height ||
    (size.width === source.width && size.height === source.height)) {
    return invalid("size");
  }

  const request: UpscaleRequest = { kind: "image_upscale", source_work: source.id, mode: draft.mode, scale: draft.scale };
  if (draft.mode === "fast") return { request, size };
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
