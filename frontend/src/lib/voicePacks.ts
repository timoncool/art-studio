import type { TFunction } from "i18next";
import type { VoiceDownload, VoiceErrorInfo, VoicePack, VoiceStatus } from "./voiceApi";



/** "en-ru-uk" -> "EN · RU · UK"; pack ids are language codes of the TinyASR model. */
export function packLabel(id: string): string {
  return id.split("-").filter(Boolean).map((code) => code.toUpperCase()).join(" · ");
}

export function packLanguages(pack: Pick<VoicePack, "id" | "languages">): string {
  return packLabel(pack.languages.length > 0 ? pack.languages.join("-") : pack.id);
}

export function downloadPct(download: Pick<VoiceDownload, "downloaded" | "total" | "phase">): number {
  if (download.phase === "extract") return 100;
  if (download.total <= 0) return 0;
  return Math.min(100, Math.max(0, (download.downloaded / download.total) * 100));
}

export function selectedPack(status: Pick<VoiceStatus, "selected_pack" | "packs"> | null): VoicePack | undefined {
  return status?.packs.find((pack) => pack.id === status.selected_pack);
}

export function installedPacks(status: Pick<VoiceStatus, "packs"> | null): VoicePack[] {
  return (status?.packs ?? []).filter((pack) => pack.installed);
}

export function voiceProblemText(t: TFunction, error: VoiceErrorInfo | string | null | undefined): string {
  if (!error) return "";
  const info = typeof error === "string" ? { code: error, detail: error } : error;
  if (info.code) {
    const translated = t(`voice.errors.${info.code}` as "voice.errors.offline", { defaultValue: "" });
    if (translated) return translated;
  }
  return info.detail || info.code;
}
