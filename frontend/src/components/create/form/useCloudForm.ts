import { useEffect, useState } from "react";
import type { ModelCard } from "../../../lib/art";
import { fetchCloudModels, type CloudForm } from "../../../lib/cloudModels";

import { schemas as catalogues } from "../generationModels";

// Selecting another route reuses the same snapshot; a catalogue refresh invalidates it.
export function useCloudForm(models: ModelCard[], card: ModelCard | undefined) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ cards: ModelCard[]; forms: CloudForm[] }>();
  const cloud = card?.place === "cloud" && card.family.startsWith("cloud:openrouter:");
  useEffect(() => {
    if (!cloud) return;
    let live = true;
    const read = catalogues.get(models) ?? fetchCloudModels();
    catalogues.set(models, read);
    void read.then(forms => {
      if (live) setResult({ cards: models, forms });
    }, () => {
      if (catalogues.get(models) === read) catalogues.delete(models);
      if (live) setResult({ cards: models, forms: [] });
    });
    return () => { live = false; };
  }, [cloud, models, attempt]);
  const forms = result?.cards === models ? result.forms : undefined;
  const form = cloud ? forms?.find(item => item.family === card.family && !item.display_only_reason) : undefined;
  return {
    form, failed: cloud && !!forms && !form,
    reload: () => { catalogues.delete(models); setResult(undefined); retry(n => n + 1); },
  };
}
