import type { ParseKeys } from "i18next";

type Key = ParseKeys<"t">;
/** A paragraph of a topic, under its own small heading when it answers one question of several. */
export type HelpPart = { head?: Key; text: Key };
export type HelpTopic = { id: string; title: Key; parts: readonly HelpPart[] };

/** The help the program carries with it: it is read from the window's own texts and needs no network. */
export const HELP_TOPICS = [
  { id: "start", title: "frame.help.start.title", parts: [{ text: "frame.help.start.p1" }, { text: "frame.help.start.p2" }, { text: "frame.help.start.p3" }] },
  { id: "settings", title: "frame.help.settings.title", parts: [{ text: "frame.help.settings.p1" }, { text: "frame.help.settings.p2" }, { text: "frame.help.settings.p3" }] },
  { id: "panels", title: "frame.help.panels.title", parts: [{ text: "frame.help.panels.p1" }, { text: "frame.help.panels.p2" }, { text: "frame.help.panels.p3" }] },
  { id: "undo", title: "frame.help.undo.title", parts: [{ text: "frame.help.undo.p1" }, { text: "frame.help.undo.p2" }] },
  { id: "keys", title: "frame.help.keys.title", parts: [{ text: "frame.help.keys.p1" }, { text: "frame.help.keys.p2" }, { text: "frame.help.keys.p3" }] },
  {
    id: "symptoms", title: "frame.help.symptoms.title", parts: [
      { head: "frame.help.symptoms.memoryHead", text: "frame.help.symptoms.memory" },
      { head: "frame.help.symptoms.slowHead", text: "frame.help.symptoms.slow" },
      { head: "frame.help.symptoms.crashHead", text: "frame.help.symptoms.crash" },
      { head: "frame.help.symptoms.loadHead", text: "frame.help.symptoms.load" },
    ],
  },
  { id: "memory", title: "frame.help.memory.title", parts: [{ text: "frame.help.memory.p1" }, { text: "frame.help.memory.p2" }] },
  { id: "hardware", title: "frame.help.hardware.title", parts: [{ text: "frame.help.hardware.p1" }, { text: "frame.help.hardware.p2" }, { text: "frame.help.hardware.p3" }] },
] as const satisfies readonly HelpTopic[];
export type HelpTopicId = (typeof HELP_TOPICS)[number]["id"];

/** The one computer this version was checked on. A machine is added here when a check on it is recorded. */
export const CHECKED_ON = { gpu: "NVIDIA GeForce RTX 4090", gb: 24, os: "Windows 11" } as const;

/** The first NVIDIA driver the fastest build of the engine runs on: `CUDA13_DRIVER` of the service's `engines/hw.rs`. */
export const NVIDIA_DRIVER_FLOOR = 580;

/** A topic as a person reads it, for the search. */
export type HelpEntry = { id: string; title: string; text: string };

const words = (query: string): string[] => query.toLocaleLowerCase().split(/\s+/).filter(Boolean);

/** The topics that hold every word of the query, those naming it in the title first; an empty query gives them all. */
export function searchHelp<Entry extends HelpEntry>(entries: readonly Entry[], query: string): Entry[] {
  const asked = words(query);
  if (asked.length === 0) return [...entries];
  const found = entries.filter((entry) => {
    const all = `${entry.title} ${entry.text}`.toLocaleLowerCase();
    return asked.every((word) => all.includes(word));
  });
  const inTitle = (entry: Entry) => asked.every((word) => entry.title.toLocaleLowerCase().includes(word));
  return [...found.filter(inTitle), ...found.filter((entry) => !inTitle(entry))];
}
