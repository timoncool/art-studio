import type { SetupStatus } from "./api";
import type { Stage } from "../store";

/** The first run is shown until pictures can be made here or the person left it (cloud, mixed, "just look around"). */
export function stageOf(status: Pick<SetupStatus, "ready"> & { firstRun: Pick<SetupStatus["firstRun"], "passed"> }): Stage {
  return status.ready || status.firstRun.passed ? "ready" : "setup";
}
