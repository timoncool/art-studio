export type Kind = "checkpoint" | "lora" | "vae" | "upscaler" | "embedding" | "other";
export type Sort = "downloads" | "newest" | "rating" | "relevance";
export type Period = "all_time" | "year" | "month" | "week" | "day";
export type KeySource = "environment" | "local_store";

export type SourceInfo = {
  id: string; name: string;
  /** What the site gives only with a key. */
  needs_key_for: string[];
  key_set: boolean; key_source: KeySource | null; environment_variable: string;
  adult_toggle: boolean; many_families: boolean; sorts: Sort[]; periods: boolean;
};
export type Media = { url: string; width: number | null; height: number | null; kind: "image" | "video"; preview_url: string | null; adult_level: number };
export type Access = { kind: "open" } | { kind: "early_access"; until: string | null } | { kind: "paid" } | { kind: "gated" };
export type Card = {
  source: string; id: string; name: string; author: string | null; kind: Kind; sub_kind: string | null;
  /** The site's own word for the base model. */
  base: string | null;
  /** The program's family of that base; null when the program has no recipe for it. */
  family: string | null;
  adult_level: number; cover: Media | null; downloads: number | null; likes: number | null; updated: string | null;
  access: Access | null; url: string;
};
export type Page = { items: Card[]; next: string | null };
export type Licence = { name: string | null; url: string | null; commercial: boolean | null; derivatives: boolean | null; credit_required: boolean | null };
export type FileRef = {
  name: string; bytes: number; sha256: string | null; format: "gguf" | "safetensors" | "other"; quant: string | null;
  primary: boolean; url: string; needs_key: boolean | null;
};
export type Example = { media: Media; prompt: string | null; negative: string | null; params: Record<string, unknown> };
export type Version = {
  id: string; name: string; base: string | null; family: string | null; published: string | null; access: Access;
  triggers: string[]; files: FileRef[]; examples: Example[];
};
export type Entry = Card & { description: string | null; licence: Licence; versions: Version[] };
export type KeyState = { source: string; set: boolean; key_source: KeySource | null; environment_variable: string };

/** A refusal of the catalogue: its stable code, its words in the window's language and the fields the window acts on. */
export class CatalogFailure extends Error {
  code: string;
  details: Record<string, unknown>;
  constructor(code: string, detail: string, details: Record<string, unknown>) {
    super(detail);
    this.name = "CatalogFailure";
    this.code = code;
    this.details = details;
  }
}
