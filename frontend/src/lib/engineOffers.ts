import type { SetupStatus } from "./api";
import type { Shown } from "./errorText";
import type { EngineOffer } from "./shell";

export type OfferQueue = {
  queue: string[];
  current: { id: string; downloadId: string | null } | null;
  refused: Record<string, Shown>;
};

export function engineStep(
  state: OfferQueue,
  { offers, status, fresh }: { offers: EngineOffer[] | null; status: SetupStatus | null; fresh: boolean },
): { start: string | null; state: OfferQueue } {
  let { queue, current, refused } = state;
  if (offers !== null) {
    const kept = queue.filter((id) => offers.some((offer) => offer.id === id && !offer.postponed));
    if (kept.length !== queue.length) queue = kept;
  }

  const active = status?.active;
  if (fresh && status && current && current.downloadId !== null) {
    const { id, downloadId } = current;
    const matching = active?.id === downloadId ? active : null;
    if (matching && matching.status !== "downloading" && matching.status !== "completed") {
      refused = {
        ...refused,
        [id]: { text: matching.error ?? "", code: matching.errorCode ?? matching.status },
      };
      current = null;
    } else if (matching?.status !== "downloading" && offers !== null && !offers.some((offer) => offer.id === id)) {
      current = null;
    }
  }

  let start: string | null = null;
  if (!current && offers !== null && fresh && status && active?.status !== "downloading" && queue.length > 0) {
    [start, ...queue] = queue;
    current = { id: start, downloadId: null };
  }
  return {
    start,
    state: queue === state.queue && current === state.current && refused === state.refused ? state : { queue, current, refused },
  };
}

export function stripText(
  offers: readonly EngineOffer[],
): { key: "shell.update.engineOne" | "shell.update.engines"; names: string; bytes: number } | null {
  if (offers.length === 0) return null;
  return {
    key: offers.length === 1 ? "shell.update.engineOne" : "shell.update.engines",
    names: offers.map((offer) => offer.name).join(", "),
    bytes: offers.reduce((total, offer) => total + offer.bytes, 0),
  };
}
