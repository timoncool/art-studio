// XMP can follow a large VP8L chunk. Skip the raster, read only the metadata.
export async function webpRecipe(blob: Blob): Promise<Record<string, string> | null> {
  const read = async (start: number, size: number) => new Uint8Array(await blob.slice(start, start + size).arrayBuffer());
  const head = await read(0, 12);
  const tag = (data: Uint8Array, at = 0) => String.fromCharCode(...data.subarray(at, at + 4));
  const boxed = tag(head,4) === "jP  " || tag(head,4) === "JXL ";
  if (!boxed && (tag(head) !== "RIFF" || tag(head, 8) !== "WEBP")) return null;
  const end = boxed ? blob.size : new DataView(head.buffer).getUint32(4, true) + 8;
  if (end > blob.size) throw new Error("truncated_webp");
  let at = 12;
  for (let i = 0; i < 128 && at + 8 <= end; i++) {
    const chunk = await read(at, 8);
    const view = new DataView(chunk.buffer);
    const size = boxed ? view.getUint32(0) - 8 : view.getUint32(4,true);
    if (size < 0) throw new Error("invalid_image_box");
    at += 8;
    if (at + size > end) throw new Error("truncated_webp_chunk");
    if (boxed ? tag(chunk,4) === "xml " : tag(chunk) === "XMP ") {
      if (size > 1024 * 1024) throw new Error("oversized_webp_metadata");
      const xml = new TextDecoder().decode(await read(at, size));
      const body = /<art:recipe>([A-Za-z0-9+/=]+)<\/art:recipe>/.exec(xml)?.[1];
      if (!body) return {};
      const text = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)));
      const entry: unknown = JSON.parse(text);
      if (!Array.isArray(entry) || entry.length !== 3 || typeof entry[1] !== "string" || !entry[2] || typeof entry[2] !== "object") throw new Error("invalid_webp_recipe");
      return { parameters: entry[1], "art-studio": JSON.stringify(entry[2]) };
    }
    at += size + (boxed ? 0 : size & 1);
  }
  return {};
}
