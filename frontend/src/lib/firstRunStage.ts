import type { SetupStatus } from "./api";
import type { Stage } from "../store";

/**
 * The first run is shown until pictures can be made here or the person left it (cloud, mixed, "just look around"),
 * and always on a computer that cannot run the least model: its exits are the first screen.
 */
export function stageOf(status: Pick<SetupStatus, "ready"> & { firstRun: Pick<SetupStatus["firstRun"], "passed" | "waitsForExit"> }): Stage {
  if (status.firstRun.passed) return "ready";
  return status.ready && !status.firstRun.waitsForExit ? "ready" : "setup";
}
