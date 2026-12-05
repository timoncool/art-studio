import { postCoded } from "./api";
import type { Input, Planned, Recipe, Task } from "./art";

export type ControlKind = "pose" | "face" | "depth" | "soft_edges" | "canny" | "lines" | "color";

type MapSource = { work: string; input?: never } | { input: string; work?: never };
export type ControlMap = { kind: ControlKind; input: Input; preview_url: string };

export type ControlEdit = {
  kind: ControlKind;
  map_input: string;
  recipe: Recipe & { operation: "edit"; count: 1; source: MapSource };
  mode: "reference";
  project: string | null;
};

export type ControlPlan = Planned & { mode: "reference"; disabled: ["strength", "start", "end", "native"] };

export const controlClient = {
  mapCreate: (kind: ControlKind, source: MapSource) => postCoded<ControlMap>("/control/maps", { kind, source }),
  plan: (edit: ControlEdit) => postCoded<ControlPlan>("/control/plan", edit),
  submit: (edit: ControlEdit) => postCoded<Task>("/control/submit", edit),
};
