import { create } from "zustand";
import { art, type ModelCard } from "../../../lib/art";
import { currentProjectVersion } from "../../projects/current";
import { typedOf } from "../createLogic";
import { useCreate } from "../createStore";
import { accepts } from "../form/size";
import { nearestAspect } from "../sections/references/logic";

export const isIdeogramFamily = (family: string | undefined): boolean =>
  family === "ideogram4" || family === "ideogram4-6";

/** An installed Ideogram model: the one already chosen, else 4.6 (it takes a reference photo), else 4.0. */
export function ideogramModelFor(models: ModelCard[], currentId: string | null): ModelCard | undefined {
  const ready = models.filter((card) => isIdeogramFamily(card.family) && !card.unavailable);
  if (ready.length === 0) return undefined;
  return ready.find((card) => card.id === currentId)
    ?? ready.find((card) => card.family === "ideogram4-6")
    ?? ready[0];
}

export function zonesAvailable(models: ModelCard[]): boolean {
  return models.some((card) => isIdeogramFamily(card.family) && !card.unavailable);
}

export type ZonesWork = { id: string; width: number; height: number };

type TriggerState = {
  ask: { id: number; work: ZonesWork } | null;
  open: { id: number; focus?: number } | null;
  request: (work: ZonesWork) => void;
  done: (id: number) => void;
  requestOpen: (focus?: number) => void;
  doneOpen: (id: number) => void;
};

let serial = 0;
let openSerial = 0;
let workRequest = 0;

export const useZonesTrigger = create<TriggerState>((set) => ({
  ask: null,
  open: null,
  request: (work) => set({ ask: { id: ++serial, work }, open: null }),
  done: (id) => set((state) => (state.ask?.id === id ? { ask: null } : state)),
  requestOpen: (focus) => {
    ++workRequest;
    set({ ask: null, open: { id: ++openSerial, focus } });
  },
  doneOpen: (id) => set((state) => (state.open?.id === id ? { open: null } : state)),
}));

/** Opens the zone editor on a finished work: switches to an installed Ideogram model and seeds the form with the work. */
export async function openZonesForWork(workId: string): Promise<void> {
  const request = ++workRequest;
  const project = currentProjectVersion();
  const form = useCreate.getState();
  const stale = () => request !== workRequest || project !== currentProjectVersion()
    || form.modelId !== useCreate.getState().modelId || form.prompt !== useCreate.getState().prompt
    || form.mode !== useCreate.getState().mode
    || (!!useCreate.getState().viewing && form.viewing !== useCreate.getState().viewing);
  const model = ideogramModelFor(form.models, form.modelId);
  if (!model) {
    useCreate.setState({ notice: { key: "zones.modelMissing" } });
    return;
  }
  let work;
  try {
    work = await art.work(workId);
  } catch (problem) {
    if (stale()) return;
    useCreate.setState({ notice: { key: "zones.openFailed", values: { detail: problem instanceof Error ? problem.message : String(problem) } } });
    return;
  }
  if (stale() || work.id !== workId) return;
  if (!useCreate.getState().models.some(card => card.id === model.id && !card.unavailable)) {
    useCreate.setState({ notice: { key: "zones.modelMissing" } });
    return;
  }
  const size = { width: work.width, height: work.height };
  useCreate.getState().moveTo({
    modelId: model.id,
    prompt: typedOf(work.recipe, work.prompt),
    aspect: nearestAspect(size.width / size.height),
    exactSize: accepts(model.size, size) ? size : null,
    mode: null,
    modePrompt: "",
    viewing: null,
    start: null,
    gallerySource: null,
  }, true);
  useZonesTrigger.getState().request({ id: work.id, width: size.width, height: size.height });
}
