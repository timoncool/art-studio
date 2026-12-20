// Opens settings at a section from anywhere in the window: the target is "section" or "section:part" (a part is a block of the section to scroll to, for example "cloud:key").
export const OPEN_SETTINGS_EVENT = "art:open-settings";
export const OPEN_HELP_EVENT = "art:open-help";
export const OPEN_KEYS_EVENT = "art:open-keys";

export const SETTINGS_SECTIONS = ["models", "cloud", "network", "engines", "interface", "library", "detectors", "voice", "keys", "agent", "privacy", "quality", "about"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** The name and the hint of every section, as keys of the window's texts. */
export const SECTION_LABEL = {
  models: ["prefs.sections.models", "prefs.sections.modelsHint"],
  cloud: ["prefs.sections.cloud", "prefs.sections.cloudHint"],
  network: ["prefs.sections.network", "prefs.sections.networkHint"],
  engines: ["shell.sections.engines", "shell.sections.enginesHint"],
  interface: ["prefs.sections.interface", "prefs.sections.interfaceHint"],
  library: ["prefs.sections.library", "prefs.sections.libraryHint"],
  detectors: ["prefs.sections.detectors", "prefs.sections.detectorsHint"],
  voice: ["prefs.sections.voice", "prefs.sections.voiceHint"],
  keys: ["prefs.sections.keys", "prefs.sections.keysHint"],
  agent: ["prefs.sections.agent", "prefs.sections.agentHint"],
  privacy: ["prefs.sections.privacy", "prefs.sections.privacyHint"],
  quality: ["prefs.sections.quality", "prefs.sections.qualityHint"],
  about: ["prefs.sections.about", "prefs.sections.aboutHint"],
} as const satisfies Record<SettingsSection, readonly [string, string]>;

export type SettingsTarget = { section: SettingsSection; part: string | null };

export function openSettings(target: string): void {
  window.dispatchEvent(new CustomEvent<string>(OPEN_SETTINGS_EVENT, { detail: target }));
}

// A target the settings window can open: a section of `available`, otherwise null (never silently the first section).
export function parseSettingsTarget(target: string | null | undefined, available: readonly SettingsSection[]): SettingsTarget | null {
  let [page, part] = (target ?? "").split(":");
  if (page === "interface" && (part === "detector" || part === "detectors")) {
    page = "detectors";
    part = "";
  } else if (page === "interface" && ["library", "gallery", "storage", "storage_format", "metrics", "image_metrics", "semantic", "semantic_review", "preview", "save_preview_gif"].includes(part)) {
    page = "library";
    if (part === "library") part = "";
  }
  if (page === "library") {
    if (part === "storage_format") part = "storage";
    if (part === "image_metrics") part = "metrics";
    if (part === "semantic_review") part = "semantic";
    if (part === "save_preview_gif") part = "gif";
  }
  const section = available.find((s) => s === page);
  return section ? { section, part: part || null } : null;
}

/** Opens the list of every key of the studio. */
export function openKeys(): void {
  window.dispatchEvent(new Event(OPEN_KEYS_EVENT));
}

export function openHelp(): void {
  window.dispatchEvent(new Event(OPEN_HELP_EVENT));
}
