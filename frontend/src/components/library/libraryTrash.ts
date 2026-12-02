import { create } from "zustand";
import { ArtError } from "../../lib/art";
import { UNDO_MS } from "../create/feedLogic";

type TrashPorts = {
  deleteWork: (id: string, keepalive: boolean) => Promise<unknown>;
  onDeleted: (ids: string[]) => void;
};

type LibraryTrash = {
  hidden: string[];
  pending: string[];
  failure: { ids: string[]; detail: string } | null;
  remove: (ids: string[]) => void;
  undo: () => void;
  flush: (keepalive?: boolean) => Promise<void>;
  retry: () => Promise<void>;
};

function detailOf(reason: unknown): string {
  if (reason instanceof ArtError) return reason.message || reason.code;
  return reason instanceof Error ? reason.message : String(reason);
}

export function createLibraryTrash({ deleteWork, onDeleted }: TrashPorts) {
  return create<LibraryTrash>((set, get) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const inFlight = new Set<string>();
    const failures = new Map<string, string>();

    function publish(pending: string[]) {
      const first = failures.values().next();
      set({
        pending,
        hidden: [...inFlight, ...pending],
        failure: first.done ? null : { ids: [...failures.keys()], detail: first.value },
      });
    }

    function cancelTimer() {
      clearTimeout(timer);
      timer = undefined;
    }

    async function send(ids: string[], keepalive: boolean, pending: string[]) {
      if (!ids.length) return;
      for (const id of ids) {
        inFlight.add(id);
        failures.delete(id);
      }
      publish(pending);
      const results = await Promise.allSettled(ids.map(async (id) => deleteWork(id, keepalive)));
      const deleted: string[] = [];
      for (const [index, result] of results.entries()) {
        const id = ids[index];
        if (result.status === "fulfilled") deleted.push(id);
        else failures.set(id, detailOf(result.reason));
      }
      try {
        if (deleted.length) onDeleted(deleted);
      } finally {
        for (const id of ids) inFlight.delete(id);
        publish(get().pending);
      }
    }

    function flush(keepalive = false) {
      cancelTimer();
      return send(get().pending, keepalive, []);
    }

    return {
      hidden: [], pending: [], failure: null,
      remove(ids) {
        const { hidden, pending } = get();
        const added = [...new Set(ids)].filter((id) => !hidden.includes(id));
        if (!added.length) return;
        for (const id of added) failures.delete(id);
        cancelTimer();
        timer = setTimeout(() => { void flush(); }, UNDO_MS);
        publish([...pending, ...added]);
      },
      undo() {
        cancelTimer();
        publish([]);
      },
      flush,
      retry() {
        return send([...failures.keys()].filter((id) => !inFlight.has(id)), false, get().pending);
      },
    };
  });
}
