import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import { downloadPct, installedPacks, packLabel, packLanguages, selectedPack, voiceProblemText } from "../src/lib/voicePacks";
import type { VoiceErrorInfo, VoicePack, VoiceStatus } from "../src/lib/voiceApi";
import en from "../src/locales/en.json";
import ru from "../src/locales/ru.json";
import zh from "../src/locales/zh.json";
import es from "../src/locales/es.json";
import fr from "../src/locales/fr.json";
import pt from "../src/locales/pt.json";

const pack = (id: string, patch: Partial<VoicePack> = {}): VoicePack => ({
  id,
  languages: id.split("-"),
  download_bytes: 33_400_935,
  installed: false,
  installed_bytes: 0,
  file: `models/voice/${id}.tzf`,
  ...patch,
});

const status = (packs: VoicePack[], selected = "en-ru-uk"): Pick<VoiceStatus, "packs" | "selected_pack"> => ({
  selected_pack: selected,
  packs,
});

describe("voice packs", () => {
  it("labels a pack by its language codes", () => {
    expect(packLabel("en-ru-uk")).toBe("EN · RU · UK");
    expect(packLabel("zh")).toBe("ZH");
    expect(packLanguages({ id: "fr-de", languages: ["fr", "de"] })).toBe("FR · DE");
    expect(packLanguages({ id: "ja", languages: [] })).toBe("JA");
  });

  it("measures download progress and treats extraction as complete", () => {
    expect(downloadPct({ phase: "download", downloaded: 0, total: 1000 })).toBe(0);
    expect(downloadPct({ phase: "download", downloaded: 250, total: 1000 })).toBe(25);
    expect(downloadPct({ phase: "download", downloaded: 1200, total: 1000 })).toBe(100);
    expect(downloadPct({ phase: "extract", downloaded: 1000, total: 1000 })).toBe(100);
    expect(downloadPct({ phase: "download", downloaded: 10, total: 0 })).toBe(0);
  });

  it("finds the selected pack and lists only installed packs", () => {
    const packs = [pack("en-ru-uk", { installed: true, installed_bytes: 46_000_000 }), pack("zh"), pack("ja", { installed: true, installed_bytes: 50_000 })];
    expect(selectedPack(status(packs))?.id).toBe("en-ru-uk");
    expect(installedPacks(status(packs)).map((p) => p.id)).toEqual(["en-ru-uk", "ja"]);
    expect(selectedPack(null)).toBeUndefined();
    expect(installedPacks(null)).toEqual([]);
  });

  it("prefers the localized text of a known error code and falls back to the server detail", () => {
    const table: Record<string, string> = { "voice.errors.offline": "offline text" };
    const t = ((key: string, options?: Record<string, unknown>) => table[key] ?? (options?.defaultValue as string) ?? key) as unknown as TFunction;
    const known: VoiceErrorInfo = { code: "offline", detail: "server detail" };
    const unknown: VoiceErrorInfo = { code: "http_500", detail: "server detail" };
    expect(voiceProblemText(t, known)).toBe("offline text");
    expect(voiceProblemText(t, unknown)).toBe("server detail");
    expect(voiceProblemText(t, null)).toBe("");
  });

  it("has the voice keys in every locale", () => {
    const files = [en, ru, zh, es, fr, pt] as Record<string, unknown>[];
    const keys = ["dictate", "dictateHint", "installTitle", "confirmBody", "downloadedLine", "installed", "retry", "failed", "settings", "errors"];
    for (const file of files) {
      const voice = file.voice as Record<string, unknown>;
      for (const key of keys) expect(voice[key], key).toBeTruthy();
      expect((voice.settings as Record<string, unknown>).installedTitle).toBeTruthy();
      expect((voice.errors as Record<string, unknown>).offline).toBeTruthy();
      const prefs = (file.prefs as { sections: Record<string, unknown> }).sections;
      expect(prefs.voice).toBeTruthy();
      expect(prefs.voiceHint).toBeTruthy();
    }
  });
});
