import { useEffect, useState } from "react";
import type { SharedEncoderInfo } from "../lib/assistant";
import { familiesApi, type FamilyView } from "../lib/families";

// An open desktop host may predate the shared-encoder provenance fields.
// Match the local catalogue exactly, never infer a bundle from a model size.
export function attachFamilies(encoders: SharedEncoderInfo[], families: FamilyView[]) {
  return encoders.map(encoder => {
    if (encoder.families || !encoder.id.startsWith("shared:")) return encoder;
    const path = "models/image/" + encoder.id.slice(7).toLowerCase();
    const matches = families.flatMap(family => {
      const files = [...family.slots.flatMap(slot => slot.choices),
        ...family.variants.flatMap(variant => variant.files)];
      const match = files.find(f => f.role === "text_encoder" && f.bytes === encoder.bytes
        && f.file.toLowerCase() === path);
      return match ? [{ id: family.id, name: family.name, part: match }] : [];
    });
    if (!matches.length) return encoder;
    const part = matches[0].part;
    return { ...encoder, component: part.id, name: part.name,
      families: matches.map(({ id, name }) => ({ id, name })) };
  });
}

export function useEncoderLinks(encoders: SharedEncoderInfo[] = []) {
  const needsLookup = encoders.some(e => !e.families);
  const [records, setRecords] = useState<FamilyView[]>([]);
  useEffect(() => {
    if (!needsLookup) return;
    let active = true;
    void familiesApi.overview().then(info => {
      if (active && Array.isArray(info?.families)) setRecords(info.families);
    }).catch(() => { /* Still allow using a local file if the catalogue is offline. */ });
    return () => { active = false; };
  }, [needsLookup]);
  return needsLookup ? attachFamilies(encoders, records) : encoders;
}
