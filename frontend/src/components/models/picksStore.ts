import { create } from "zustand";
import type { Entry, FileRef } from "../../lib/catalog";
import { catalog } from "../../lib/catalogClient";
import { useAssets } from "./assetsStore";
import { failureView, fileVerdict, ignoredOf, pickOf, replacedBy, type Picked } from "./modelsLogic";
import { useModels } from "./modelsStore";

/** A model or a file chosen for a batch download. `file` names the file when a person ticked it on a page; a model chosen by its tile or its link has its file found by reading its page. */
export type Chosen = { key: string; source: string; id: string; name: string; file: string | null; url: string | null; picked: Picked };

type Model = { source: string; id: string; name: string; url?: string };

/** Whether a pick is a file ticked on the page of this model. */
export const ofPage = (page: { source: string; id: string }) => (one: Chosen) => one.file !== null && one.source === page.source && one.id === page.id;

type State = {
  picks: Chosen[];
  /** Ticks or unticks a model by its tile; its page is read for the file and the size. */
  toggle: (card: Model) => void;
  /** Adds models by their links; the ones already chosen stay as they are. */
  add: (found: { source: string; id: string }[]) => void;
  /** Ticks or unticks one file of an open page. */
  toggleFile: (entry: Model & { versions: Entry["versions"] }, version: string, file: FileRef) => void;
  remove: (key: string) => void;
  clear: () => void;
  /** Reads again the models whose page could not be read. */
  retry: () => void;
  /** Hands every file that can be downloaded without a question to the queue and unticks it; the rest stay for a person. With `page`, only the files ticked on that model's page. */
  download: (page?: { source: string; id: string }) => void;
};

export const cardKey = (source: string, id: string) => `${source}:${id}`;
export const fileKey = (source: string, id: string, version: string, file: string) => `${source}:${id}:${version}:${file}`;

export const usePicks = create<State>((set, get) => {
  let reading = false;
  const settle = (key: string, patch: Partial<Chosen>) => set((state) => ({ picks: state.picks.map((one) => (one.key === key ? { ...one, ...patch } : one)) }));
  /** One page at a time: the sites count their requests. */
  const read = async () => {
    if (reading) return;
    reading = true;
    for (;;) {
      const next = get().picks.find((one) => one.picked.state === "reading");
      if (!next) break;
      const models = useModels.getState();
      const source = models.sources.find((one) => one.id === next.source);
      try {
        const entry = await catalog.entry(next.source, next.id, models.adult && !!source?.adult_toggle);
        settle(next.key, { name: entry.name, url: entry.url, picked: pickOf(entry.versions, source, ignoredOf(models.ignored, entry)) });
      } catch (problem) {
        settle(next.key, { picked: { state: "failed", problem: failureView(problem) } });
      }
    }
    reading = false;
  };
  const push = (found: Model[]) => {
    set((state) => ({
      picks: [...state.picks, ...found.filter((one) => !state.picks.some((had) => had.key === cardKey(one.source, one.id)))
        .map((one): Chosen => ({ key: cardKey(one.source, one.id), source: one.source, id: one.id, name: one.name, file: null, url: one.url ?? null, picked: { state: "reading" } }))],
    }));
    void read();
  };
  return {
    picks: [],
    toggle: (card) => {
      const key = cardKey(card.source, card.id);
      if (get().picks.some((one) => one.key === key)) return get().remove(key);
      push([card]);
    },
    add: (found) => push(found.map((one) => ({ ...one, name: one.id }))),
    toggleFile: (entry, version, file) => {
      const key = fileKey(entry.source, entry.id, version, file.name);
      if (get().picks.some((one) => one.key === key)) return get().remove(key);
      const source = useModels.getState().sources.find((one) => one.id === entry.source);
      const verdict = fileVerdict(file, source);
      const picked: Picked = verdict === "ready" ? { state: "ready", version, file: file.name, bytes: file.bytes, old: replacedBy(entry.versions, version) } : verdict === "have" ? { state: "have" } : { state: "look", why: verdict };
      set((state) => ({ picks: [...state.picks, { key, source: entry.source, id: entry.id, name: `${entry.name} · ${file.name}`, file: file.name, url: entry.url ?? null, picked }] }));
    },
    remove: (key) => set((state) => ({ picks: state.picks.filter((one) => one.key !== key) })),
    clear: () => set({ picks: [] }),
    retry: () => {
      set((state) => ({ picks: state.picks.map((one) => (one.picked.state === "failed" ? { ...one, picked: { state: "reading" } } : one)) }));
      void read();
    },
    download: (page) => {
      const models = useModels.getState();
      const sent = new Set<string>();
      const taken = page ? ofPage(page) : () => true;
      for (const one of get().picks) {
        if (one.picked.state !== "ready" || !taken(one)) continue;
        const adult = models.adult && !!models.sources.find((source) => source.id === one.source)?.adult_toggle;
        useAssets.getState().enqueue({ source: one.source, entry: one.id, version: one.picked.version, file: one.picked.file, adult, accept_unverified: false }, one.file ? one.name : `${one.name} · ${one.picked.file}`, one.picked.bytes, one.url, one.picked.old, "ask");
        sent.add(one.key);
      }
      set((state) => ({ picks: state.picks.filter((one) => !sent.has(one.key) && !(one.picked.state === "have" && taken(one))) }));
    },
  };
});
