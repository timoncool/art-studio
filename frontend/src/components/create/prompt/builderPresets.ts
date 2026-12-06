import { create } from "zustand";
import rawBuiltins from "../../../data/builder-presets.json";
import frameOptions from "../../../data/frame-options.json";
import { tokenize } from "./syntax";

export type BuilderOption = {
  id: string;
  phrase: string;
  label: string;
  labels?: Record<string, string>;
};

export type BuilderGroup = {
  id: string;
  label: string;
  labels?: Record<string, string>;
  options: BuilderOption[];
};

export type BuilderPreset = {
  id: string;
  name: string;
  names?: Record<string, string>;
  builtin?: boolean;
  kind: "photo" | "custom";
  groups: BuilderGroup[];
};

const STORAGE_KEY = "art-studio:builder-presets-v1";
const ACTIVE_KEY = "art-studio:builder-active-v1";

export const BUILTIN_PRESETS: BuilderPreset[] = rawBuiltins as BuilderPreset[];

export function labelFor(entry: { label: string; labels?: Record<string, string> }, lang: string): string {
  const short = lang.split("-")[0];
  return entry.labels?.[short] ?? entry.labels?.en ?? entry.label;
}

export function presetTitle(preset: BuilderPreset, lang: string): string {
  const short = lang.split("-")[0];
  return preset.names?.[short] ?? preset.names?.en ?? preset.name;
}

function escapeRx(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
}

function commentMasked(text: string): string {
  let masked = text;
  for (const token of tokenize(text)) {
    if (token.kind === "comment") {
      masked = masked.slice(0, token.from) + " ".repeat(token.to - token.from) + masked.slice(token.to);
    }
  }
  return masked;
}

function findGroupMatch(text: string, group: BuilderGroup): { id: string; from: number; to: number } | null {
  const masked = commentMasked(text);
  const sorted = [...group.options].sort((a, b) => b.phrase.length - a.phrase.length);
  for (const option of sorted) {
    if (!option.phrase.trim()) continue;
    const rx = new RegExp(`(?<![A-Za-z0-9/])${escapeRx(option.phrase)}(?![A-Za-z0-9])(?!\\.\\d)`, "i");
    const match = rx.exec(masked);
    if (match) {
      return { id: option.id, from: match.index, to: match.index + match[0].length };
    }
  }
  return null;
}

export function readCustomPreset(text: string, preset: BuilderPreset): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const group of preset.groups) {
    out[group.id] = findGroupMatch(text, group)?.id ?? null;
  }
  return out;
}

function cutPhrase(text: string, start: number, end: number): string {
  let from = start;
  let to = end;
  const lead = /,[ \t]*$/.exec(text.slice(0, from));
  if (lead) from -= lead[0].length;
  else to += /^[ \t]*,[ \t]*/.exec(text.slice(to))?.[0].length ?? (from === 0 ? /^[ \t]*/.exec(text.slice(to))![0].length : 0);
  return text.slice(0, from) + text.slice(to);
}

function appendPhrase(text: string, phrase: string): string {
  const base = text.trimEnd();
  if (!base) return phrase;
  const last = tokenize(base).at(-1);
  if (last?.kind === "comment" && last.to === base.length) return `${base}\n${phrase}`;
  return /[.,]$/.test(base) ? `${base} ${phrase}` : `${base}, ${phrase}`;
}

export function applyCustomPresetOption(text: string, group: BuilderGroup, optionId: string | null): string {
  const found = findGroupMatch(text, group);
  const wanted = optionId ? group.options.find((o) => o.id === optionId) : undefined;
  if (!wanted) {
    return found ? cutPhrase(text, found.from, found.to) : text;
  }
  if (found) {
    if (found.id === wanted.id) return text;
    return text.slice(0, found.from) + wanted.phrase + text.slice(found.to);
  }
  return appendPhrase(text, wanted.phrase);
}

export function clearCustomPreset(text: string, preset: BuilderPreset): string {
  let out = text;
  for (const group of preset.groups) {
    out = applyCustomPresetOption(out, group, null);
  }
  return out;
}

export function parseOptionsText(raw: string): BuilderOption[] {
  const lines = raw
    .split(/\r?\n/)
    .flatMap((line) => (line.includes("=") ? [line] : line.split(",")))
    .map((s) => s.trim())
    .filter(Boolean);
  return lines.map((entry, idx) => {
    const eq = entry.indexOf("=");
    if (eq > 0) {
      const label = entry.slice(0, eq).trim();
      const phrase = entry.slice(eq + 1).trim();
      return { id: `opt_${idx}_${phrase.slice(0, 12).replace(/\W+/g, "_")}`, label: label || phrase, phrase: phrase || label };
    }
    return { id: `opt_${idx}_${entry.slice(0, 12).replace(/\W+/g, "_")}`, label: entry, phrase: entry };
  });
}

export function optionsToText(options: BuilderOption[], lang = "en"): string {
  return options
    .map((o) => {
      const lbl = labelFor(o, lang);
      return lbl !== o.phrase ? `${lbl} = ${o.phrase}` : o.phrase;
    })
    .join("\n");
}

export function presetFromBuiltin(source: BuilderPreset, copyName: string): BuilderPreset {
  const id = `custom_${Date.now().toString(36)}`;
  if (source.kind === "photo") {
    const groups: BuilderGroup[] = Object.entries(frameOptions)
      .filter(([k]) => k !== "palette")
      .map(([k, list]) => ({
        id: k,
        label: k,
        options: (list as { id: string; phrase: string; label?: string }[]).map((o) => ({
          id: o.id,
          phrase: o.phrase,
          label: o.label ?? o.phrase,
        })),
      }));
    return { id, name: copyName, kind: "custom", groups };
  }
  return {
    id,
    name: copyName,
    kind: "custom",
    groups: source.groups.map((g) => ({
      id: g.id,
      label: g.label,
      labels: g.labels ? { ...g.labels } : undefined,
      options: g.options.map((o) => ({ ...o, labels: o.labels ? { ...o.labels } : undefined })),
    })),
  };
}

function readStoredCustom(): { presets: BuilderPreset[]; error: string | null } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { presets: [], error: null };
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("invalid_presets_format");
    const valid = parsed.filter(
      (item): item is BuilderPreset =>
        Boolean(item) && typeof item === "object" && typeof item.id === "string" && typeof item.name === "string" && Array.isArray(item.groups),
    );
    return { presets: valid.map((p) => ({ ...p, builtin: false, kind: "custom" })), error: null };
  } catch (err) {
    return { presets: [], error: err instanceof Error ? err.message : String(err) };
  }
}

function readActiveId(): string {
  try {
    return localStorage.getItem(ACTIVE_KEY) || "photo";
  } catch {
    return "photo";
  }
}

type BuilderPresetsState = {
  custom: BuilderPreset[];
  activeId: string;
  storageError: string | null;
  setActive: (id: string) => void;
  saveCustom: (preset: BuilderPreset) => void;
  deleteCustom: (id: string) => void;
};

const initial = readStoredCustom();

export const useBuilderPresets = create<BuilderPresetsState>((set, get) => ({
  custom: initial.presets,
  activeId: readActiveId(),
  storageError: initial.error,
  setActive: (id) => {
    try {
      localStorage.setItem(ACTIVE_KEY, id);
    } catch {
      // keep in memory even if storage is locked
    }
    set({ activeId: id });
  },
  saveCustom: (preset) => {
    const clean: BuilderPreset = { ...preset, builtin: false, kind: "custom", name: preset.name.trim() || preset.id };
    const next = [...get().custom.filter((p) => p.id !== clean.id), clean];
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      localStorage.setItem(ACTIVE_KEY, clean.id);
      set({ custom: next, activeId: clean.id, storageError: null });
    } catch (err) {
      set({ custom: next, activeId: clean.id, storageError: err instanceof Error ? err.message : String(err) });
    }
  },
  deleteCustom: (id) => {
    const next = get().custom.filter((p) => p.id !== id);
    const nextActive = get().activeId === id ? "photo" : get().activeId;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      localStorage.setItem(ACTIVE_KEY, nextActive);
      set({ custom: next, activeId: nextActive, storageError: null });
    } catch (err) {
      set({ custom: next, activeId: nextActive, storageError: err instanceof Error ? err.message : String(err) });
    }
  },
}));
