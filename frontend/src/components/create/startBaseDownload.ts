import { familyOf } from "../models/familiesLogic";
import { restrictedAccess, useFamilies } from "../models/familiesStore";
import type { InstallView, ModelInstall } from "./useModelInstall";

export function startBaseDownload(install: ModelInstall, view: InstallView, familyId: string) {
  const { resolution } = view;
  if (install.downloading || view.running || resolution?.kind !== "missing") return;
  const free = install.status?.freeBytes;
  const family = familyOf(useFamilies.getState().overview, familyId);
  if ((family && restrictedAccess(family)) || (free != null && resolution.space > free)) {
    install.ask(resolution.requiredIds);
    return;
  }
  void install.start(resolution.ids);
}
