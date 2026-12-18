export type WorkFormat = "webp" | "png" | "jpg" | "jph" | "jxl" | "original";
const key = "art.export.format";
export function defaultWorkFormat(): WorkFormat {
  try {
    const last = localStorage.getItem(key);
    if (last === "png" || last === "jpg" || last === "jxl" || last === "jph" || last === "original") return last;
  } catch { /* Private browsing. */ }
  return "webp";
}
export function rememberFormat(format: WorkFormat) {
  try { localStorage.setItem(key, format); } catch { /* Storage is optional. */ }
}
export function exportUrl(url: string, format: WorkFormat, include = true, quality = 95) {
  const endpoint = url.replace(/\/display$/, "/file");
  if (format === "original") return endpoint + "?original=true";
  return endpoint + "?format=" + format + (format === "jpg" ? "&quality=" + quality : "") + (!include || format === "jpg" ? "&with_params=false" : "");
}

export const formatNames = { jph: "HTJ2K", jxl: "JPEG XL", webp: "WebP", png: "PNG", jpg: "JPEG" };
