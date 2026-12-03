import type { TFunction } from "i18next";
import type { DownloadJob, DownloadStatus, SetupStatus } from "./api";
import type { Shown } from "./errorText";
import type { EngineOffer } from "./shell";

export type OfferQueue = {
  queue: string[];
  current: { id: string; downloadId: string | null; name?: string } | null;
  refused: Record<string, EngineRefusal>;
};

export type EngineRefusal = Shown & {
  name?: string;
  downloadStatus?: Exclude<DownloadStatus, "downloading" | "completed">;
};

export function hasResumableCatalogueDownload(active: DownloadJob | null | undefined, aside?: string | null): boolean {
  return active?.label != null && (active.status === "paused" || active.status === "interrupted") && active.id !== aside;
}

export function engineStep(
  state: OfferQueue,
  { offers, status, fresh, aside }: {
    offers: EngineOffer[] | null;
    status: SetupStatus | null;
    fresh: boolean;
    aside?: string | null;
  },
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
        [id]: { text: matching.error ?? "", code: matching.errorCode ?? matching.status, downloadStatus: matching.status },
      };
      current = null;
    } else if (matching?.status !== "downloading") {
      if (!status.components.some((component) => component.id === id && component.installed)) {
        refused = { ...refused, [id]: { text: "", code: "download_unconfirmed" } };
      }
      current = null;
    }
  }

  let start: string | null = null;
  if (!current && offers !== null && fresh && status &&
    active?.status !== "downloading" && !hasResumableCatalogueDownload(active, aside) && queue.length > 0) {
    [start, ...queue] = queue;
    current = { id: start, downloadId: null };
  }
  return {
    start,
    state: queue === state.queue && current === state.current && refused === state.refused ? state : { queue, current, refused },
  };
}

export function fmtEngineBytes(bytes: number, language: string, t: TFunction): string {
  const number = (value: number, digits: number) => value.toLocaleString(language, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  if (bytes >= 1e9) return `${number(bytes / 1e9, 1)} ${t("units.gb")}`;
  if (bytes >= 1e6) return `${number(bytes / 1e6, 0)} ${t("units.mb")}`;
  if (bytes >= 1e3) return `${number(bytes / 1e3, 0)} ${t("units.kb")}`;
  return `${number(bytes, 0)} ${t("units.b")}`;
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
