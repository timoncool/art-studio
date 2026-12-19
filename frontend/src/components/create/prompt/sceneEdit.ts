import { named } from "../sections/references/logic";
import { captionToText, structuredCaption } from "./zones";

/** Voice and prompt enhancement edit the scene, never the layout document. */
export function sceneEdit(value: string) {
  const caption = structuredCaption(value);
  const invalidDocument = !caption && /^\s*\{\s*"/.test(value);
  const text = caption ? caption.high_level_description?.trim() || "" : value.trim();
  const replace = (next: string) => caption
    ? JSON.stringify({ ...caption, high_level_description: next.trim() })
    : next.trim();
  return {
    source: caption && !text ? captionToText(caption) : text,
    invalidDocument,
    structured: caption !== null,
    preservesReferences: (next: string) => named(text).join(",") === named(next).join(","),
    replace,
    append: (words: string) => replace([text, words.trim()].filter(Boolean).join(" ")),
  };
}
