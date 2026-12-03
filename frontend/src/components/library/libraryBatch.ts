import { create } from "zustand";
import type { WorkSummary } from "../../lib/art";
import { marksToFlip } from "../create/feedLogic";

type Marks = Pick<WorkSummary, "favorite" | "disliked">;
type MarkKind = keyof Marks;
type MarkPatch = Partial<Marks>;

type BatchPorts = {
  markWork: (id: string, patch: MarkPatch) => Promise<Marks>;
  saveWork: (id: string) => Promise<void>;
  onMarked: (id: string, marks: Marks) => void;
  onMarksSettled: () => void;
};

type Batch = { kind: "mark"; ids: string[]; patch: MarkPatch } | { kind: "save"; ids: string[] };
type LibraryBatch = {
  busy: Batch["kind"] | null;
  failure: Pick<Batch, "kind" | "ids"> | null;
  mark: (works: WorkSummary[], kind: MarkKind) => Promise<void>;
  save: (ids: string[]) => Promise<void>;
  retry: () => Promise<void>;
};

export function createLibraryBatch({ markWork, saveWork, onMarked, onMarksSettled }: BatchPorts) {
  return create<LibraryBatch>((set, get) => {
    let refused: Batch | null = null;

    async function run(batch: Batch) {
      if (get().busy || batch.ids.length === 0) return;
      const failed: string[] = [];
      let marked = false;
      refused = null;
      set({ busy: batch.kind, failure: null });
      try {
        for (const id of batch.ids) {
          if (batch.kind === "mark") {
            let marks: Marks;
            try {
              marks = await markWork(id, batch.patch);
            } catch {
              failed.push(id);
              continue;
            }
            marked = true;
            onMarked(id, marks);
          } else {
            try {
              await saveWork(id);
            } catch {
              failed.push(id);
            }
          }
        }
        if (marked) onMarksSettled();
      } finally {
        refused = failed.length ? { ...batch, ids: failed } : null;
        set({ busy: null, failure: refused && { kind: refused.kind, ids: refused.ids } });
      }
    }

    return {
      busy: null, failure: null,
      async mark(works, kind) {
        if (get().busy) return;
        const ids = [...new Set(works.map(({ id }) => id))];
        const marks = Object.fromEntries(works.map((work) => [work.id, work]));
        const patch = { [kind]: !ids.every((id) => marks[id][kind]) };
        await run({ kind: "mark", ids: marksToFlip(ids, marks, kind), patch });
      },
      save: (ids) => run({ kind: "save", ids: [...new Set(ids)] }),
      async retry() {
        if (refused) await run(refused);
      },
    };
  });
}
