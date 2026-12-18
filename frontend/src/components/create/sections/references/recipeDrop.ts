import { MAX_PICTURES } from "../../batch";
import { webpRecipe } from "../../../../lib/webpRecipe";
import type { Recipe } from "../../../../lib/art";
import { pngText } from "../../../viewer/viewerLogic";

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const ART_KEYWORD = "art-studio";
const TEXT_TYPES = ["iTXt", "tEXt", "zTXt"];
export const RECIPE_PREFIX_BYTES = 1024 * 1024;
const RECIPE_RECORD_BYTES = 256 * 1024;

type SavedPngRecipe = Pick<Recipe,
  "model" | "negative" | "width" | "height" | "steps" | "seed" | "guidance" |
  "sampler" | "scheduler" | "count" | "batch_count" | "batch_size" | "auto_batch" | "seed_mode" | "variants" | "template"
> & { prompt: string; operation?: "create" };

type InvalidReason = "prefix_limit" | "truncated" | "compressed" | "invalid_record" |
  "malformed_recipe" | "unsupported_recipe";

export type PngRecipeResult =
  | { kind: "none" }
  | { kind: "invalid"; reason: InvalidReason }
  | { kind: "recipe"; recipe: SavedPngRecipe };

const invalid = (reason: InvalidReason): PngRecipeResult => ({ kind: "invalid", reason });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isUnsigned = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isPositiveU32 = (value: unknown): boolean => isUnsigned(value) && value > 0 && value <= 0xffffffff;

const recipeFields = {
  model: (value) => isText(value) && value.trim() !== "" && !/[\\/]/u.test(value) && !value.includes("\0"),
  prompt: isText,
  operation: (value) => value === "create",
  negative: isText,
  width: isPositiveU32,
  height: isPositiveU32,
  steps: isPositiveU32,
  count: isPositiveU32,
  batch_count: isPositiveU32,
  auto_batch: value => typeof value === "boolean",
  batch_size: value => isUnsigned(value) && value >= 1 && value <= MAX_PICTURES,
  seed_mode: value => value === "random" || value === "locked" || value === "up",
  seed: isUnsigned,
  guidance: (value) => typeof value === "number" && Number.isFinite(value),
  sampler: isText,
  scheduler: isText,
  template: isText,
  variants: (value) => value === "random" || value === "all",
} satisfies Record<keyof SavedPngRecipe, (value: unknown) => boolean>;

function parseRecord(text: string): PngRecipeResult {
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return invalid("invalid_record");
    throw error;
  }
  if (!isRecord(record) || !isText(record.id) || record.id.trim() === "" ||
    !isRecord(record.origin) || (record.parent !== null && !isRecord(record.parent))) {
    return invalid("invalid_record");
  }

  const recipe = record.recipe;
  if (!isRecord(recipe) || !recipeFields.model(recipe.model) || !isText(recipe.prompt)) {
    return invalid("malformed_recipe");
  }
  for (const [key, value] of Object.entries(recipe)) {
    if (!Object.hasOwn(recipeFields, key)) return invalid("unsupported_recipe");
    if (!recipeFields[key as keyof SavedPngRecipe](value)) {
      return invalid(key === "operation" || key === "variants" ? "unsupported_recipe" : "malformed_recipe");
    }
  }
  return { kind: "recipe", recipe: recipe as SavedPngRecipe };
}

function chunkCrc(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Reads only the metadata before the image data. Restoration of a scalar create recipe is up to the caller. */
export async function readPngRecipe(blob: Blob): Promise<PngRecipeResult> {
  if (["image/webp","image/jph","image/jxl"].includes(blob.type) || ("name" in blob && /\.(jph|jxl)$/i.test(String(blob.name)))) {
    try {
      const text = (await webpRecipe(blob))?.[ART_KEYWORD];
      if (!text) return { kind: "none" };
      return new TextEncoder().encode(text).length <= RECIPE_RECORD_BYTES ? parseRecord(text) : invalid("prefix_limit");
    } catch { return invalid("invalid_record"); }
  }
  const bytes = new Uint8Array(await blob.slice(0, RECIPE_PREFIX_BYTES).arrayBuffer());
  if (PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)) return { kind: "none" };

  const view = new DataView(bytes.buffer);
  let artEnd = 0;
  let offset = PNG_SIGNATURE.length;
  while (offset + 8 <= bytes.length) {
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    // The IDAT payload can extend past the prefix even in an ordinary PNG.
    if (type === "IDAT" || type === "IEND") {
      if (artEnd === 0) return { kind: "none" };
      return parseRecord(pngText(bytes.subarray(0, artEnd)).text[ART_KEYWORD]);
    }

    const start = offset + 8;
    const size = view.getUint32(offset);
    const crcOffset = start + size;
    const end = crcOffset + 4;
    if (end > blob.size) return invalid("truncated");
    if (end > bytes.length) return invalid("prefix_limit");
    if (chunkCrc(bytes.subarray(offset + 4, crcOffset)) !== view.getUint32(crcOffset)) return invalid("invalid_record");

    if (TEXT_TYPES.includes(type) && size >= ART_KEYWORD.length &&
      String.fromCharCode(...bytes.subarray(start, start + ART_KEYWORD.length)) === ART_KEYWORD) {
      const keywordEnd = start + ART_KEYWORD.length;
      if (keywordEnd === crcOffset || bytes[keywordEnd] === 0) {
        if (artEnd !== 0 || keywordEnd + 1 >= crcOffset) return invalid("invalid_record");
        if (size > RECIPE_RECORD_BYTES) return invalid("prefix_limit");
        if (type === "zTXt" || (type === "iTXt" && bytes[keywordEnd + 1] === 1)) return invalid("compressed");
        if (type !== "iTXt" || bytes[keywordEnd + 1] !== 0 || bytes[keywordEnd + 2] !== 0) {
          return invalid("invalid_record");
        }
        const body = bytes.subarray(keywordEnd + 3, crcOffset);
        const languageEnd = body.indexOf(0);
        const translationEnd = languageEnd < 0 ? -1 : body.indexOf(0, languageEnd + 1);
        if (translationEnd === -1) return invalid("invalid_record");
        try {
          new TextDecoder("utf-8", { fatal: true }).decode(body.subarray(languageEnd + 1));
        } catch (error) {
          if (error instanceof TypeError) return invalid("invalid_record");
          throw error;
        }
        artEnd = end;
      }
    }
    offset = end;
  }
  return invalid(bytes.length < blob.size ? "prefix_limit" : "truncated");
}
