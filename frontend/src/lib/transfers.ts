import { create } from "zustand";

type Spec = { kind: "image" | "export"; name: string; total: number; work?: string };
export type Transfer = Spec & {
  id: number; done: number; status: "running" | "done" | "failed" | "cancelled"; error?: string;
};
type State = {
  rows: Transfer[]; exportRequested: boolean; downloadsOpen: boolean;
  remove: (id: number) => void; clear: () => void;
};
export const useTransfers = create<State>((set) => ({
  rows: [], exportRequested: false, downloadsOpen: false,
  remove: id => set(s => ({ rows: s.rows.filter(r => r.id !== id || r.status === "running") })),
  clear: () => set(s => ({ rows: s.rows.filter(r => r.status === "running" || r.status === "failed") })),
}));

// Keep only session metadata, never the bytes, prompts or local file handles.
let sequence = 0;
export function startTransfer(spec: Spec) {
  const id = ++sequence;
  const first: Transfer = { ...spec, id, status: "running", done: 0 };
  useTransfers.setState(state => {
    let history = 0;
    return { rows: [first, ...state.rows.filter(row => row.status === "running" || ++history <= 49)] };
  });
  const update = (change: (row: Transfer) => Partial<Transfer>) => useTransfers.setState(s => ({
    rows: s.rows.map(r => r.id === id && r.status === "running" ? { ...r, ...change(r) } : r),
  }));
  return {
    progress: (done: number) => update(r => ({ done: Math.min(r.total, Math.max(r.done, done)) })),
    finish: () => update(r => ({ status: "done", done: r.total })),
    cancel: () => update(() => ({ status: "cancelled" })),
    fail: (error: string) => update(() => ({ status: "failed", error })),
  };
}
