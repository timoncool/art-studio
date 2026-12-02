import { showInLibrary } from "../library/libraryNav";
import { canvasOpenAvailable, openCanvasWork } from "../canvas/canvasStore";
import { useCreate } from "./createStore";
import { menuFor, type MenuItemId } from "./feedLogic";
import { referencesReady, useFeed } from "./feedStore";

/** The facts about the picture on screen that decide what its menu offers. */
export function menuFacts(work: string) {
  const create = useCreate.getState();
  const model = create.models.find((card) => card.id === create.modelId);
  const task = create.tasks.find((one) => one.units.some((unit) => unit.work === work));
  const unit = task?.units.find((one) => one.work === work);
  return {
    canUpscale: !!model?.caps.upscale, canExtend: !!model && model.caps.mask !== "none", referencesReady, fromWords: task?.operation === "create",
    sizeKnown: !!unit && unit.size.width > 0 && unit.size.height > 0,
    canEdit: !!work && canvasOpenAvailable(),
  };
}

export const menuOf = (work: string) => menuFor(menuFacts(work));

/** Does what a menu item says to a work; an item that is off does nothing. */
export function runMenuItem(item: MenuItemId, work: string): void {
  const create = useCreate.getState();
  const feed = useFeed.getState();
  const available = menuOf(work).flatMap((group) => group.items).find((one) => one.id === item)?.enabled;
  if (!available) return;
  switch (item) {
    case "upscale": void feed.showWork(work).then((task) => { if (task) create.setMode("upscale"); }); break;
    case "extend": void feed.showWork(work).then((task) => { if (task) create.setMode("extend"); }); break;
    case "gallery": showInLibrary(work); break;
    case "reference": feed.takeAsReference([work]); break;
    case "similar": void feed.similar(work); break;
    case "prompt": void feed.branchFrom(work); break;
    case "open": void feed.showWork(work).then((task) => { if (task) create.set({ viewing: work }); }); break;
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
    case "size": {
      const unit = create.tasks.flatMap((one) => one.units).find((one) => one.work === work);
      if (unit) useCreate.setState({ exactSize: { width: unit.size.width, height: unit.size.height } });
      break;
    }
    case "edit": openCanvasWork(work); break;
    case "newProject": case "control": case "template": case "compare": break;
  }
}

/** A key of the feed: runs the item, or tells the person why it cannot be done now. */
export function runKeyItem(item: MenuItemId, work: string): void {
  const entry = menuOf(work).flatMap((group) => group.items).find((one) => one.id === item);
  if (entry && !entry.enabled && entry.reason) {
    useFeed.setState({ notice: { words: { key: entry.reason as "create.soon" | "canvas.unavailable" }, detail: null } });
    return;
  }
  runMenuItem(item, work);
}
