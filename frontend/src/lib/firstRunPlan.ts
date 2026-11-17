import type { FirstRunHow, FirstRunReport } from "./api";

export type DownloadRow = { id: string; name: string; bytes: number; done: boolean; takenFrom: string | null };

export type DownloadPlan = {
  rows: DownloadRow[];
  /** Bytes still to fetch: only the engine build when a model that works here is on disk. */
  missing: number;
  /** The model the first picture is made with: the one on disk, else the least model. */
  family: string | null;
  /** Name of the model that was found on disk; null when the files are still to be fetched. */
  found: string | null;
};

/** What the Download screen lists and counts, from the service's account of the least model; `components` say which row a neighbouring program gave. */
export function downloadPlan(report: FirstRunReport, engineLabel: string, components: { id: string; takenFrom?: string | null }[]): DownloadPlan {
  const least = report.minimum;
  if (!least) return { rows: [], missing: 0, family: null, found: null };
  const from = (id: string) => components.find((component) => component.id === id)?.takenFrom ?? null;
  const builds = least.builds.map((build) => ({ id: build.id, name: `${engineLabel}: ${build.name}`, bytes: build.bytes, done: build.installed, takenFrom: from(build.id) }));
  const files = least.models_ready ? [] : least.files.map((file) => ({ id: file.id, name: file.name, bytes: file.bytes, done: file.presence !== "missing", takenFrom: from(file.id) }));
  return { rows: [...builds, ...files], missing: least.missing_bytes, family: least.picture_family, found: least.models_ready ? least.picture_name : null };
}

/** How the first run is recorded when the person leaves it with a picture screen behind them. */
export function howInstalled(ownAtStart: boolean, imported: boolean): FirstRunHow {
  return ownAtStart || imported ? "own_models" : "installed";
}
