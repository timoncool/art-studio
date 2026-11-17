import { useCreate } from "./createStore";
import { menuFor, type MenuItemId } from "./feedLogic";
import { referencesReady, useFeed } from "./feedStore";

/** The facts about the picture on screen that decide what its menu offers. */
export function menuFacts(work: string) {
  const create = useCreate.getState();
  const model = create.models.find((card) => card.id === create.modelId);
  const task = create.tasks.find((one) => one.units.some((unit) => unit.work === work));
  return { canUpscale: !!model?.caps.upscale, canExtend: !!model && model.caps.mask !== "none", referencesReady, fromWords: task?.operation === "create" };
}

export const menuOf = (work: string) => menuFor(menuFacts(work));

/** Does what a menu item says to a work; an item that is off does nothing. */
export function runMenuItem(item: MenuItemId, work: string): void {
  const create = useCreate.getState();
  const feed = useFeed.getState();
  const available = menuOf(work).flatMap((group) => group.items).find((one) => one.id === item)?.enabled;
  if (!available) return;
  switch (item) {
    case "upscale": void feed.showWork(work).then(() => create.setMode("upscale")); break;
    case "extend": void feed.showWork(work).then(() => create.setMode("extend")); break;
    case "reference": feed.takeAsReference([work]); break;
    case "similar": void feed.similar(work); break;
    case "prompt": void feed.branchFrom(work); break;
    case "open": create.set({ viewing: work }); break;
    case "download": feed.saveWorks([work]); break;
    case "remove": feed.removeWorks([work]); break;
    case "promptOnly": {
      const task = create.tasks.find((one) => one.units.some((unit) => unit.work === work));
      if (task) create.set({ prompt: task.prompt });
      break;
    }
    case "seed": {
      const unit = create.tasks.flatMap((one) => one.units).find((one) => one.work === work);
      if (unit) create.set({ seed: String(unit.seed) });
      break;
    }
    case "edit": case "newProject": case "control": case "template": case "compare": case "gallery": break;
  }
}
