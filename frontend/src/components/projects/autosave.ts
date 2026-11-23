export type SaveStatus = "saved" | "pending" | "saving" | "conflict" | "failed";

/** What a save answers: done, refused because someone else saved after the state it was made on, or failed with the reason. */
export type SaveOutcome = { kind: "saved" } | { kind: "conflict" } | { kind: "failed"; reason: string };

export type Autosave<T> = {
  /** The value as it stands now: saved after the delay unless it is what was saved last. */
  touch: (value: T) => void;
  /** Saves at once what waits; resolves when nothing is in flight. */
  flush: () => Promise<void>;
  /** Starts from a value that is already saved (a project just read): nothing waits, a conflict is over. */
  reset: (value: T | null) => void;
  /** The value that was not saved: the draft a conflict or a failure leaves. */
  draft: () => T | null;
  status: () => SaveStatus;
};

/**
 * Saves a value a set time after its last change, one save at a time. A value equal to the saved one is not sent.
 * A conflict stops the saving until `reset`: the draft stays for the person to decide on. A failure is retried by
 * the next change or a `flush`.
 */
export function createAutosave<T>(options: { delay: number; save: (value: T) => Promise<SaveOutcome>; onStatus: (status: SaveStatus, reason: string | null) => void }): Autosave<T> {
  let saved: string | null = null;
  let wanted: { value: T; text: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let flight: Promise<void> | null = null;
  let status: SaveStatus = "saved";
  // a reset while a save is in flight makes that save's answer stale
  let epoch = 0;
  const say = (next: SaveStatus, reason: string | null = null) => {
    status = next;
    options.onStatus(next, reason);
  };
  const run = (): Promise<void> => {
    if (flight) return flight;
    if (!wanted || status === "conflict") return Promise.resolve();
    const sent = wanted;
    const mine = epoch;
    say("saving");
    flight = options.save(sent.value).then((outcome) => {
      if (mine !== epoch) return;
      flight = null;
      if (outcome.kind === "conflict") return say("conflict");
      if (outcome.kind === "failed") return say("failed", outcome.reason);
      saved = sent.text;
      if (wanted === sent) {
        wanted = null;
        return say("saved");
      }
      say("pending");
      return run();
    });
    return flight;
  };
  return {
    touch: (value) => {
      const text = JSON.stringify(value);
      if (status === "conflict") {
        wanted = { value, text };
        return;
      }
      clearTimeout(timer);
      if (text === saved && !flight) {
        wanted = null;
        if (status !== "saved") say("saved");
        return;
      }
      wanted = { value, text };
      if (!flight && status !== "pending") say("pending");
      timer = setTimeout(() => void run(), options.delay);
    },
    flush: async () => {
      clearTimeout(timer);
      await run();
      if (flight) await flight;
    },
    reset: (value) => {
      clearTimeout(timer);
      epoch++;
      flight = null;
      wanted = null;
      saved = value === null ? null : JSON.stringify(value);
      say("saved");
    },
    draft: () => wanted?.value ?? null,
    status: () => status,
  };
}
