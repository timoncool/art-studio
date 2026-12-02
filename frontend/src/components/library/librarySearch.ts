import { createWorksSearch } from "../create/search/searchStore";
import { art } from "../../lib/art";
import { createLibraryTrash } from "./libraryTrash";

export const useLibrarySearch = createWorksSearch({ alwaysOpen: true });

const trashListeners = new Set<(ids: string[]) => void>();

export const useLibraryTrash = createLibraryTrash({
  deleteWork: (id, keepalive) => art.deleteWork(id, keepalive),
  onDeleted: (ids) => {
    useLibrarySearch.getState().forget(ids);
    for (const listener of trashListeners) listener(ids);
  },
});

export function subscribeLibraryTrash(listener: (ids: string[]) => void) {
  trashListeners.add(listener);
  return () => { trashListeners.delete(listener); };
}
