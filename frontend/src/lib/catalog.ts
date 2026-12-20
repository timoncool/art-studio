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
  family_filter?: boolean;
  name_only_families?: string[];
  kind_filter?: readonly Kind[] | null;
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
  /** The id of the asset this card is on this computer. */
  installed: string | null;
};
export type Page = { items: Card[]; next: string | null };
export type Licence = { name: string | null; url: string | null; commercial: boolean | null; derivatives: boolean | null; credit_required: boolean | null };
export type FileRef = {
  name: string; bytes: number; sha256: string | null; format: "gguf" | "safetensors" | "other"; quant: string | null;
  primary: boolean; url: string; needs_key: boolean | null;
  /** The id of the asset with this file's SHA-256 on this computer. */
  installed: string | null;
};
export type Example = { media: Media; prompt: string | null; negative: string | null; params: Record<string, unknown> };
export type Version = {
  id: string; name: string; base: string | null; family: string | null; published: string | null; access: Access;
  triggers: string[]; files: FileRef[]; examples: Example[];
  /** The id of the asset one of this version's files is on this computer. */
  installed: string | null;
};
export type Entry = Card & { description: string | null; licence: Licence; versions: Version[] };
export type KeyState = { source: string; set: boolean; key_source: KeySource | null; environment_variable: string };

/** Where an installed file came from: the site and the ids its page names it with. */
export type Origin = { source: string; entry: string; version: string; file: string; url: string };
// ss_tag_frequency describes the dataset, not words that activate a LoRA.
// Keep it in metadata and search, never add it to the prompt.
export const activationWords = (triggers: { from: string; word: string }[]) =>
  triggers.filter(item => item.from === "site" || item.from === "sidecar").map(item => item.word);

export type Trigger = { word: string; from: "site" | "sidecar" | "header" };
/** An example kept on the disk with an installed file; its picture is `/assets/{id}/examples/{n}`. */
export type KeptExample = {
  n: number; prompt: string | null; negative: string | null; params: Record<string, unknown>;
  width: number | null; height: number | null; adult_level: number;
};
/** An installed file of a model as `/assets` answers it. */
export type Asset = {
  id: string; name: string; kind: Kind; sub_kind: string | null; family: string | null; base: string | null;
  /** Families that resolve to this path. An empty array means none; null or omission means unavailable. */
  used_by?: { id: string; name: string }[] | null;
  /** Studio components are listed for inspection only and do not have a content hash in this view. */
  read_only?: boolean;
  /** Under the data folder, with `/`. */
  file: string;
  bytes: number; sha256: string; verified: boolean; origin: Origin | null; triggers: Trigger[]; licence: Licence | null;
  description: string | null;
  header?: { tags: { word: string; count: number }[] } | null;
  /** Unix seconds. */
  installed_at: number | null;
  cover: boolean; examples: KeptExample[]; copies: string[]; problems: string[];
};
export type Scan = { assets: Asset[]; pending: string[] };
export type Deleted = { id: string; name: string; freed_bytes: number; files: string[] };
/** What the header of a safetensors file says before the download. */
export type Peek = {
  file: string; bytes: number; sha256: string | null; kind: Kind;
  /** The base the trainer wrote into the header. */
  base: string | null;
  site_base: string | null; family: string | null; triggers: Trigger[];
};
/** The file to install: the ids a page names it with. */
export type FileAsk = { source: string; entry: string; version: string; file: string; adult: boolean; accept_unverified: boolean };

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
