import { useEffect, useState } from "react";
import { familiesApi, type Overview } from "../../lib/families";
import type { SetupComponent } from "../../lib/api";

/** Setup lists both programs and model files. A quant label is not a role:
 * a Q8 text encoder belongs here while even an unquantized denoiser does not. */
export function generatorFiles({ families }: Pick<Overview, "families">): Set<string> {
  const ids = new Set<string>();
  for (const family of families) {
    for (const file of [
      ...family.files, ...family.missing, ...(family.optional_files ?? []),
      ...family.variants.flatMap((variant) => variant.files),
      ...family.slots.flatMap((slot) => slot.choices),
      ...(family.selection ?? []).flatMap((row) => row.parts),
    ]) {
      if (file.role === "diffusion" || file.role === "uncond_diffusion") ids.add(file.id);
    }
  }
  return ids;
}

/** Resolve roles once per setup manifest, not once per second as download status polls. */
export function useGeneratorFiles(components?: SetupComponent[]) {
  const manifest = components?.map((item) => item.id).join("\0");
  const [revision, retry] = useState(0);
  const [roles, setRoles] = useState<{ manifest: string; revision: number; ids: Set<string> | null }>();
  useEffect(() => {
    if (!manifest) return;
    let stale = false;
    void familiesApi.overview().then(generatorFiles).then((ids) => {
      if (!stale) setRoles({ manifest, revision, ids });
    }, () => {
      if (!stale) setRoles({ manifest, revision, ids: null });
    });
    return () => { stale = true; };
  }, [manifest, revision]);
  return {
    ids: roles?.manifest === manifest && roles?.revision === revision ? roles.ids : undefined,
    retry: () => retry((n) => n + 1),
  };
}
