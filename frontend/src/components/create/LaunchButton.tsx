import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, Check, ChevronDown, Dices, Expand, Maximize2, Shuffle, SlidersHorizontal, Sparkles, TriangleAlert, X, type LucideIcon } from "lucide-react";
import type { ModelCard } from "../../lib/art";
import { keyLabel, useKeymap, withKey } from "../../lib/keyStore";
import { useCreate } from "./createStore";
import { useSize } from "./form/hooks";
import { buttonMenu, countdown, ownsRecipe, remaining, requiredAction, routeOf, span, type MenuEntry } from "./launch";
import { fourVariants, openVariations, refineShown, shownWork } from "./launchActions";
import { launchPlanOf, useVariants } from "./prompt/variantsStore";
import { shownOf } from "./taskViews";
import { useNow, type Launch } from "./useLaunch";
import { useSections } from "./sections";
import { useGrid } from "./sections/grid/store";
import { gridCellsNow } from "./sections/grid/fields";

/** What stops the launch, each reason with the button that fixes it; reasons that only spoil the result follow. */
export function ProblemList({ launch }: { launch: Launch }) {
  const { t } = useTranslation();
  const { listOpen, closeList } = launch;
  useEffect(() => {
    if (!listOpen) return;
    const escape = (event: KeyboardEvent) => {
      // an overlay above the composer takes its own Escape first
      if (event.key !== "Escape" || document.querySelector('[aria-modal="true"]')) return;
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
            <span>{problem.id === "needs-mask" && `${t("queue.operation.fill")}: `}{t(problem.words.key, problem.words.values ?? {})}</span>
            <span className="cr-fixes">
              {problem.fix && (
                <button type="button" className="cr-chip cr-small" onClick={problem.fix.run}>{t(problem.fix.words.key, problem.fix.words.values ?? {})}</button>
              )}
              {problem.more?.map((fix, at) => (
                <button key={at} type="button" className="cr-chip cr-small" onClick={fix.run}>{t(fix.words.key, fix.words.values ?? {})}</button>
              ))}
            </span>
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

const MENU_KEYS = {
  create: "create.go", vary: "create.launch.vary", refine: "create.launch.refine", upscale: "create.operation.upscale", extend: "create.operation.extend",
  four: "create.launch.fourVariants",
} as const satisfies Record<MenuEntry["id"], string>;
const MENU_ACTIONS = { vary: "create-vary", upscale: "create-upscale" } as const;
const MENU_ICONS = { create: Sparkles, vary: Shuffle, refine: SlidersHorizontal, upscale: Maximize2, extend: Expand, four: Dices } satisfies Record<MenuEntry["id"], LucideIcon>;

/** The menu beside the main button: what the button does, chosen by hand, and the quick launches of the picture on screen. */
function ModeMenu({ off }: { off: boolean }) {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const hasPicture = useCreate((s) => { const { unit } = shownOf(s); return unit?.status === "done" && !!unit.work; });
  const setMode = useCreate((s) => s.setMode);
  useKeymap();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", escape); };
  }, [open]);
  const pick = (id: MenuEntry["id"]) => {
    setOpen(false);
    if (id === "create") setMode(null);
    else if (id === "vary") openVariations();
    else if (id === "refine") refineShown();
    else if (id === "four") {
      const shown = shownWork();
      if (shown) void fourVariants(shown.work);
    } else setMode(id);
  };
  const menu = buttonMenu(mode, hasPicture);
  const item = (entry: MenuEntry, role: "menuitemradio" | "menuitem") => {
    const Icon = MENU_ICONS[entry.id];
    return (
      <button key={entry.id} type="button" role={role} aria-checked={role === "menuitemradio" ? entry.on : undefined} disabled={!entry.ready} title={entry.id in MENU_ACTIONS ? withKey(t(MENU_KEYS[entry.id]), MENU_ACTIONS[entry.id as keyof typeof MENU_ACTIONS]) : undefined} onClick={() => pick(entry.id)}>
        <Icon size={15} />{t(MENU_KEYS[entry.id])}
        {!entry.ready && <small>{t("create.launch.needsShown")}</small>}
        {entry.on && <Check size={14} className="cr-menu-on" aria-hidden="true" />}
      </button>
    );
  };
  return (
    // Escape inside the menu closes the menu only: the composer's own Escape would also leave the mode
    <span className="cr-more" ref={box} onKeyDown={(event) => { if (open && event.key === "Escape") { event.stopPropagation(); setOpen(false); } }}>
      <button
        type="button" className={`cr-caret${off ? " off" : ""}`} title={t("create.launch.modeMenu")} aria-label={t("create.launch.modeMenu")}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
      >
        <ChevronDown size={16} />
      </button>
      {open && (
        <div className="cr-menu" role="menu" aria-label={t("create.launch.modeMenu")}>
          {menu.modes.map((entry) => item(entry, "menuitemradio"))}
          <div className="cr-menu-sep" role="separator" />
          {menu.quick.map((entry) => item(entry, "menuitem"))}
        </div>
      )}
    </span>
  );
}

/** The main button: a click launches, Shift+click launches first in the queue, and a blocked button opens the list of reasons. */
export function MainButton({ launch }: { launch: Launch }) {
  const { t } = useTranslation();
  const submitting = useCreate((s) => s.submitting);
  const running = useCreate((s) => s.tasks.find((task) => task.units.some((unit) => unit.status === "running"))
    ?.units.find((unit) => unit.status === "running"));
  const now = useNow(running !== undefined);
  const left = countdown(running?.eta, running?.etaAt, now);
  const words = left === null ? null : remaining(left, true);
  const time = words ? t(words.key, words.values ?? {}) : null;
  const required = requiredAction(launch.stops);
  let label = launch.label;
  if (required) {
    const { id, words } = required;
    const reason = words.key === "create.parts.problem" ? words.values?.text : t(words.key, words.values ?? {});
    label = t("create.launch.problems", {
      label: id === "needs-mask" ? `${t("queue.operation.fill")}: ${reason}` : reason,
      count: launch.stops.length,
    });
  }
  const [shown, swapping] = useSwap(label);
  const off = launch.stops.length > 0;
  return (
    <span className="cr-split">
      <button
        type="button" className={`cr-main gap-2${off ? " off" : ""}`} disabled={submitting} aria-label={time ? `${launch.name} · ${time}` : launch.name}
        aria-expanded={off ? launch.listOpen : undefined} onClick={(event) => launch.go({ ahead: event.shiftKey })}
      >
        <span className={swapping ? "sw" : ""}>{shown}</span>
        {time && <span className="mono" role="timer">{time}</span>}
      </button>
      <ModeMenu off={off} />
    </span>
  );
}

/** The line under the main button: what the press takes, what it makes, where the result goes and how long it lasts. */
export function RouteLine({ model, busy }: { model: ModelCard | undefined; busy: boolean }) {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const size = useSize(model);
  const typedCount = useCreate((s) => s.count);
  const everyWay = useVariants((s) => launchPlanOf(s)?.pictures ?? null);
  const count = everyWay ?? typedCount;
  const plan = useCreate((s) => s.plan);
  const factor = useCreate((s) => s.factor);
  const sides = useCreate((s) => s.sides);
  const start = useCreate((s) => s.start);
  const notice = useCreate((s) => s.notice);
  const shown = useCreate((s) => shownOf(s).unit);
  const variation = useCreate((s) => s.variation);
  const pictureModel = useCreate((s) => { const id = shownOf(s).task?.model; return id ? s.models.find((card) => card.id === id)?.name ?? id : null; });
  useKeymap();
  const createKeys = ["create-go", "create-first"].map(keyLabel).filter(Boolean).join(" · ");
  const route = routeOf({
    mode, model, size, count, plan, factor, sides,
    shown: mode === "refine" && start ? start.size : shown?.status === "done" ? shown.size : null,
  });
  const gridPlan = useGrid((s) => (s.on && !mode ? s.plan : null));
  useSections((s) => s.revision);
  const gridCells = gridPlan ? gridCellsNow(model) : null;
  const pictures = gridPlan ? gridCells ?? 0 : route.pictures;
  const estimateState = gridPlan ? gridPlan.state : plan.state;
  const seconds = gridPlan ? (gridPlan.state === "ok" ? gridPlan.plan.seconds : null) : route.seconds;
  const planned = seconds !== null && Number.isFinite(seconds) && seconds > 0 ? span(seconds) : null;
  let estimate = null;
  if (planned) {
    const time = t(planned.key, planned.values ?? {});
    estimate = !gridPlan && route.otherStart ? t("create.launch.otherStart", { time }) : time;
  } else if (estimateState === "asking") {
    estimate = t(gridPlan ? "grid.plan.asking" : "firstRun.checking");
  } else if (estimateState !== "idle") {
    estimate = t("grid.plan.timeUnknown");
  }
  return (
    <div className="cr-route">
      {notice && <span className="cr-route-note">{t(notice.key, notice.values ?? {})}</span>}
      <span className="cr-grow" />
      {busy && <span className="cr-route-part">{t("create.launch.firstHint")}</span>}
      <span className="cr-route-part">{(ownsRecipe(mode, variation) ? pictureModel : route.model) ?? t("create.noModel")}</span>
      {route.size && <span className="cr-route-part mono">{route.size.width} × {route.size.height}</span>}
      <span className="cr-route-part">{t("create.launch.formula", { count: pictures })}</span>
      <span className="cr-route-part cr-route-to"><ArrowRight size={13} aria-hidden="true" />{t("create.launch.toGallery")}</span>
      {!mode && estimate && <span className="cr-route-part mono" role="status">{estimate}</span>}
      {!gridPlan && route.slower && <span className="cr-route-part warn">{t("create.withOffload")}</span>}
      {createKeys && <span className="cr-route-part mono">{createKeys}</span>}
    </div>
  );
}
