import { ApiError } from "../../../lib/api";
import { requireSize, type VisionResult } from "./regionApi";

type SourcePixels = Pick<ImageData, "width" | "height"> & { data: Uint8Array | Uint8ClampedArray };
type InstanceMask = Pick<VisionResult["masks"][number], "input_id"> &
  Pick<VisionResult, "width" | "height"> & { data: Uint8Array };
type ObjectLayerPixels = Pick<InstanceMask, "input_id" | "width" | "height"> & { data: Uint8ClampedArray };

export function objectsToLayers(source: SourcePixels, masks: readonly InstanceMask[]): ObjectLayerPixels[] {
  const { width, height } = source;
  const pixelCount = width * height;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 ||
      source.data.length !== pixelCount * 4) {
    throw new ApiError("region_size_mismatch", "");
  }
  if (!masks.length) throw new ApiError("result_invalid", "");

  const uniqueMasks = new Map<string, Uint8Array>();
  for (const { input_id, width, height, data } of masks) {
    requireSize({ width, height }, source);
    if (data.length !== pixelCount) throw new ApiError("region_size_mismatch", "");
    if (!input_id.trim()) throw new ApiError("result_invalid", "");

    const previous = uniqueMasks.get(input_id);
    if (previous) {
      if (!data.every((value, index) => value === previous[index])) throw new ApiError("result_invalid", "");
    } else {
      if (!data.some((value) => value !== 0)) throw new ApiError("result_invalid", "");
      uniqueMasks.set(input_id, data);
    }
  }

  return Array.from(uniqueMasks, ([input_id, mask]) => {
    const data = new Uint8ClampedArray(source.data);
    for (let index = 0; index < pixelCount; index++) {
      const alpha = index * 4 + 3;
      data[alpha] = Math.round(data[alpha] * mask[index] / 255);
    }
    return { input_id, width, height, data };
  });
}
