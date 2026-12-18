import { useBatch } from "./form/useBatch";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../lib/art";
import { useCreate } from "./createStore";
import { useSize } from "./form/hooks";
import { routeOf } from "./launch";
import { launchPlanOf, useVariants } from "./prompt/variantsStore";
import { useSections } from "./sections";
import { gridCellsNow } from "./sections/grid/fields";
import { useGrid } from "./sections/grid/store";
import { shownOf } from "./taskViews";

export function useLaunchEstimate(model: ModelCard | undefined) {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const size = useSize(model);
  const { total: typedCount } = useBatch();
  const everyWay = useVariants((s) => launchPlanOf(s)?.pictures ?? null);
  const count = everyWay ?? typedCount;
  const plan = useCreate((s) => s.plan);
  const factor = useCreate((s) => s.factor);
  const sides = useCreate((s) => s.sides);
  const start = useCreate((s) => s.start);
  const shown = useCreate((s) => shownOf(s).unit);
  const original = useCreate((s) => s.gallerySource);
  const models = useCreate((s) => s.models);
  const route = routeOf({
    mode, model, models, size, count, plan, factor, sides,
    shown: mode && original ? (mode === "refine" ? size : original.size)
      : mode === "refine" && start ? start.size : shown?.status === "done" ? shown.size : null,
  });
  const gridPlan = useGrid((s) => (s.on && !mode ? s.plan : null));
  useSections((s) => s.revision);
  const pictures = gridPlan ? (gridCellsNow(model) ?? 0) : route.pictures;
  const estimateState = gridPlan ? gridPlan.state : plan.state;
  const seconds = gridPlan ? (gridPlan.state === "ok" ? gridPlan.plan.seconds : null) : route.seconds;
  const formula = t("create.launch.formula", { count: pictures });
  return { mode, route, gridPlan, estimateState, seconds, formula };
}
