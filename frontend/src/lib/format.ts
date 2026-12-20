import i18n from "./i18n";

function formatSize(bytes: number, base: 1000 | 1024) {
  if (bytes >= base ** 3) return `${(bytes / base ** 3).toFixed(1)} ${i18n.t("units.gb")}`;
  if (bytes >= base ** 2) return `${(bytes / base ** 2).toFixed(0)} ${i18n.t("units.mb")}`;
  if (bytes >= base) return `${(bytes / base).toFixed(0)} ${i18n.t("units.kb")}`;
  return `${bytes} ${i18n.t("units.b")}`;
}

// Hardware capacities match the resource monitor. File and download sizes stay decimal.
export const fmtMemory = (bytes: number) => formatSize(bytes, 1024);
export const fmtBytes = (bytes: number) => formatSize(bytes, 1000);
