// Opens settings at a section from anywhere in the window: the target is "section" or "section:part" (a part is a block of the section to scroll to, for example "cloud:key").
export const OPEN_SETTINGS_EVENT = "art:open-settings";
export const OPEN_HELP_EVENT = "art:open-help";
export const OPEN_KEYS_EVENT = "art:open-keys";

export const SETTINGS_SECTIONS = ["models", "cloud", "network", "interface", "keys", "agent", "privacy", "quality", "about"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export type SettingsTarget = { section: SettingsSection; part: string | null };

export function openSettings(target: string): void {
  window.dispatchEvent(new CustomEvent<string>(OPEN_SETTINGS_EVENT, { detail: target }));
}

// A target the settings window can open: a section of `available`, otherwise null (never silently the first section).
export function parseSettingsTarget(target: string | null | undefined, available: readonly SettingsSection[]): SettingsTarget | null {
  const [page, part] = (target ?? "").split(":");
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
