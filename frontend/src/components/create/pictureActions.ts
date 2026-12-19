import type { WorkSummary } from "../../lib/art";
import { openGalleryWork } from "./openGalleryWork";
import { showInLibrary } from "../library/libraryNav";
import { canvasOpenAvailable, openCanvasWork, useCanvas } from "../canvas/canvasStore";
import { useCreate } from "./createStore";
import { capableModelsFor } from "./createLogic";
import { menuFor, shownWork, type MenuItemId } from "./feedLogic";
import { referencesReady, useFeed } from "./feedStore";
import { openZonesForWork, zonesAvailable } from "./prompt/zonesStore";
import { useFeedSearch } from "./search/feedSearch";
import { isFiltered } from "./search/worksQuery";

let openRequest = 0;

function foundWork(work: string) {
  const search = useFeedSearch.getState();
  if (!search.open || !isFiltered(search.state) || useFeed.getState().hidden.includes(work)) return undefined;
  const represented = useCreate.getState().tasks.some((task) =>
    shownWork(task) === work && task.units.some(({ status }) => status === "running" || status === "queued"));
  return represented ? undefined : search.found.find(({ id }) => id === work);
}

/** The facts about the picture on screen that decide what its menu offers. */
export function menuFacts(work: string, gallery?: WorkSummary) {
  const create = useCreate.getState();
  const model = create.models.find((card) => card.id === create.modelId);
  const task = create.tasks.find((one) => one.units.some((unit) => unit.work === work));
  const unit = task?.units.find((one) => one.work === work);
  const found = gallery ?? foundWork(work);
  return {
    canUpscale: !!found || unit?.status === "done", canExtend: !!model && (model.caps.mask !== "none" || capableModelsFor(create.models, "extend").length > 0), referencesReady,
    fromWords: (found?.operation ?? task?.operation) === "create",
    sizeKnown: found ? found.width > 0 && found.height > 0 : !!unit && unit.size.width > 0 && unit.size.height > 0,
    canEdit: !!work && canvasOpenAvailable(),
    canZones: zonesAvailable(create.models),
  };
}

export const menuOf = (work: string, gallery?: WorkSummary) => menuFor(menuFacts(work, gallery));

/** Does what a menu item says to a work; an item that is off does nothing. */
export function runMenuItem(item: MenuItemId, work: string, gallery?: WorkSummary): void {
  const create = useCreate.getState();
  const feed = useFeed.getState();
  if (feed.hidden.includes(work)) return;
  const available = menuOf(work, gallery).flatMap((group) => group.items).find((one) => one.id === item)?.enabled;
  if (!available) return;
  const found = gallery ?? foundWork(work);
  switch (item) {
    case "upscale": void feed.showWork(work).then((task) => { if (task) create.setMode("upscale"); }); break;
    case "extend": void feed.showWork(work).then((task) => { if (task) create.setMode("extend"); }); break;
    case "gallery": showInLibrary(work); break;
    case "reference": feed.takeAsReference([work]); break;
    case "similar": void feed.similar(work); break;
    case "prompt": void feed.branchFrom(work); break;
    case "open": {
      const request = ++openRequest;
      if (gallery) {
        void openGalleryWork(gallery, true);
      } else if (found) {
        create.set({ viewing: null, viewingCompare: false });
        useFeedSearch.getState().view(work);
      } else {
        void feed.showWork(work).then((task) => {
          if (task && request === openRequest) create.set({ viewing: work, viewingCompare: false });
        });
      }
      break;
    }
    case "download": feed.saveWorks([work]); break;
    case "remove": feed.removeWorks([work]); break;
    case "promptOnly": {
      if (found) { create.set({ prompt: found.prompt }); break; }
      const task = create.tasks.find((one) => one.units.some((unit) => unit.work === work));
      if (task) create.set({ prompt: task.prompt });
      break;
    }
    case "seed": {
      if (found) { create.set({ seed: String(found.seed) }); break; }
      const unit = create.tasks.flatMap((one) => one.units).find((one) => one.work === work);
      if (unit) create.set({ seed: String(unit.seed) });
      break;
    }
    case "size": {
      if (found) {
        useCreate.setState({ exactSize: { width: found.width, height: found.height } });
        break;
      }
      const unit = create.tasks.flatMap((one) => one.units).find((one) => one.work === work);
      if (unit) useCreate.setState({ exactSize: { width: unit.size.width, height: unit.size.height } });
      break;
    }
    case "edit": {
      const canvas = useCanvas.getState();
      const open = canvas.active ? canvas.tabs[canvas.active] : undefined;
      if (open?.doc.sourceWork === work) canvas.deactivate();
      else openCanvasWork(work);
      break;
    }
    case "zones": void openZonesForWork(work); break;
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
