import { createWorksSearch } from "../create/search/searchStore";
import { extensionOf } from "../create/feedLogic";
import { art, ArtError } from "../../lib/art";
import { createLibraryBatch } from "./libraryBatch";
import { createLibraryTrash } from "./libraryTrash";

export const useLibrarySearch = createWorksSearch({ alwaysOpen: true });

async function saveWork(id: string) {
  const response = await fetch(art.fileUrl(id));
  if (!response.ok) throw new ArtError("library_download_http", "", {}, {}, response.status);
  const file = await response.blob();
  const extension = extensionOf(file.type);
  if (!extension || !file.size) throw new ArtError("library_download_image", "", {});

  const link = document.createElement("a");
  const url = URL.createObjectURL(file);
  try {
    link.href = url;
    link.download = `${id}.${extension}`;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

export const useLibraryBatch = createLibraryBatch({
  markWork: (id, patch) => art.markWork(id, patch),
  saveWork,
  onMarked: (id, marks) => useLibrarySearch.getState().patchMarks(id, marks),
  onMarksSettled: () => useLibrarySearch.getState().reread(),
});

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
