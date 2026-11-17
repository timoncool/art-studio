import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, TriangleAlert, X } from "lucide-react";
import { sizeFor, type ModelCard } from "../../lib/art";
import { useCreate } from "./createStore";
import { clock, leftOf, routeOf, span } from "./launch";
import { shownOf } from "./taskViews";
import { useNow, type Launch } from "./useLaunch";

/** What stops the launch, each reason with the button that fixes it; reasons that only spoil the result follow. */
export function ProblemList({ launch }: { launch: Launch }) {
  const { t } = useTranslation();
  const { listOpen, closeList } = launch;
  useEffect(() => {
    if (!listOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      closeList();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listOpen]);
  if (!listOpen) return null;
  return (
    <div className="cr-problems" role="group" aria-label={t("create.launch.problemList")}>
      <div className="cr-problems-head">
        <TriangleAlert size={15} aria-hidden="true" />
        <b>{t("create.launch.problemList")}</b>
        <span className="cr-grow" />
        <button type="button" className="cr-icon" title={t("create.leave")} aria-label={t("create.leave")} onClick={closeList}><X size={16} /></button>
      </div>
      <ul>
        {launch.problems.map((problem) => (
          <li key={problem.id} className={problem.blocks ? "" : "note"}>
            <span>{t(problem.words.key, problem.words.values ?? {})}</span>
            {problem.fix && (
              <button type="button" className="cr-chip cr-small" onClick={problem.fix.run}>{t(problem.fix.words.key, problem.fix.words.values ?? {})}</button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The text shown keeps the old words while the new ones swap in; the swap is the label's motion. */
function useSwap(text: string): [string, boolean] {
  const [shown, setShown] = useState(text);
  useEffect(() => {
    if (text === shown) return;
    const timer = window.setTimeout(() => setShown(text), 120);
    return () => window.clearTimeout(timer);
  }, [text, shown]);
  return [shown, text !== shown];
}

/** The main button: a click launches, Shift+click launches first in the queue, and a blocked button opens the list of reasons. */
export function MainButton({ launch }: { launch: Launch }) {
  const submitting = useCreate((s) => s.submitting);
  const [shown, swapping] = useSwap(launch.label);
  return (
    <button
      type="button" className={`cr-main${launch.stops.length ? " off" : ""}`} disabled={submitting} aria-label={launch.name}
      aria-expanded={launch.stops.length ? launch.listOpen : undefined} onClick={(event) => launch.go({ ahead: event.shiftKey })}
    >
      <span className={swapping ? "sw" : ""}>{shown}</span>
    </button>
  );
}

/** The line under the main button: what the press takes, what it makes, where the result goes and how long it lasts. */
export function RouteLine({ model, busy }: { model: ModelCard | undefined; busy: boolean }) {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const aspect = useCreate((s) => s.aspect);
  const exactSize = useCreate((s) => s.exactSize);
  const count = useCreate((s) => s.count);
  const plan = useCreate((s) => s.plan);
  const factor = useCreate((s) => s.factor);
  const sides = useCreate((s) => s.sides);
  const start = useCreate((s) => s.start);
  const notice = useCreate((s) => s.notice);
  const shown = useCreate((s) => shownOf(s).unit);
  const making = useCreate((s) => s.tasks.find((task) => task.units.some((unit) => unit.status === "running")) ?? s.tasks.find((task) => task.units.some((unit) => unit.status === "queued")));
  const now = useNow(busy);
  const route = routeOf({
    mode, model, size: model ? exactSize ?? sizeFor(model, aspect) : null, count, plan, factor, sides,
    shown: mode === "refine" && start ? start.size : shown?.status === "done" ? shown.size : null,
  });
  const left = busy && making ? leftOf(making, now) : null;
  const planned = route.seconds == null ? null : span(route.seconds);
  return (
    <div className="cr-route">
      {notice && <span className="cr-route-note">{t(notice.key, notice.values ?? {})}</span>}
      <span className="cr-grow" />
      {busy && <span className="cr-route-part">{t("create.launch.firstHint")}</span>}
      {left != null && <span className="cr-route-part mono" role="timer">{t("create.launch.left", { time: clock(left) })}</span>}
      <span className="cr-route-part">{route.model ?? t("create.noModel")}</span>
      {route.size && <span className="cr-route-part mono">{route.size.width} × {route.size.height}</span>}
      <span className="cr-route-part">{t("create.launch.formula", { count: route.pictures })}</span>
      <span className="cr-route-part cr-route-to"><ArrowRight size={13} aria-hidden="true" />{t("create.launch.toGallery")}</span>
      {planned && <span className="cr-route-part mono">{t(planned.key, planned.values ?? {})}</span>}
      {route.slower && <span className="cr-route-part warn">{t("create.withOffload")}</span>}
    </div>
  );
}
