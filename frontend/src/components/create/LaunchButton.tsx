import "./launch-feedback.css";
import { modelLabelById } from "./modelLabel";
import { useBatch } from "./form/useBatch";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUp, Check, ChevronDown, Dices, Expand, Loader2, Maximize2, Shuffle, SlidersHorizontal, Sparkles, TriangleAlert, X, type LucideIcon } from "lucide-react";
import type { ModelCard } from "../../lib/art";
import { useKeymap, withKey } from "../../lib/keyStore";
import { modalOpen } from "../../lib/modal";
import { Tip } from "../Hint";
import { useCreate } from "./createStore";
import { buttonMenu, countdown, ownsRecipe, remaining, requiredAction, span, type MenuEntry } from "./launch";
import { fourVariants, openVariations, refineShown, shownWork } from "./launchActions";
import { useLaunchEstimate } from "./launchEstimate";
import { shownOf } from "./taskViews";
import { useNow, type Launch } from "./useLaunch";

/** What stops the launch, each reason with the button that fixes it; reasons that only spoil the result follow. */
export function ProblemList({ launch }: { launch: Launch }) {
  const { t } = useTranslation();
  const { listOpen, closeList } = launch;
  if (!listOpen) return null;
  return (
    <div className="cr-problems" role="group" aria-label={t("create.launch.problemList")} onKeyDown={(event) => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented || modalOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      closeList();
    }}>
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
function ModeMenu({ off, launch }: { off: boolean; launch: Launch }) {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const hasPicture = useCreate((s) => { const { unit } = shownOf(s); return unit?.status === "done" && !!unit.work; });
  const setMode = useCreate((s) => s.setMode);
  useKeymap();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented && !modalOpen()) setOpen(false);
    };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", escape); };
  }, [open]);
  const pick = (id: MenuEntry["id"]) => {
    setOpen(false);
    if (id === "create") setMode(null);
    else if (id === "vary") openVariations();
    else if (id === "refine") (launch.chooseRefine ?? refineShown)();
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
    <span className="cr-more" ref={box} onKeyDown={(event) => {
      if (!open || event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented || modalOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      trigger.current?.focus({ preventScroll: true });
      setOpen(false);
    }}>
      <button
        ref={trigger}
        type="button" className={`cr-caret${off ? " off" : ""}`} title={t("create.launch.modeMenu")} aria-label={t("create.launch.modeMenu")}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
      >
        {launch.promptOnly && <span className="cr-only-text">{t("canvas.neuralize.promptOnly")}</span>}
        <ChevronDown size={16} />
      </button>
      {open && (
        <div className="cr-menu" role="menu" aria-label={t("create.launch.modeMenu")}>
          {/* Refine already has its source picker in the form. Re-entering it
              here would silently drop the prepared composite and typed prompt. */}
          {menu.modes.filter(entry => mode !== "refine" || entry.id !== "refine").map((entry) => item(entry, "menuitemradio"))}
          <div className="cr-menu-sep" role="separator" />
          {menu.quick.map((entry) => item(entry, "menuitem"))}
        </div>
      )}
    </span>
  );
}

/** The main button: a click launches, Shift+click launches first in the queue, and a blocked button opens the list of reasons. */
type Estimate = ReturnType<typeof useLaunchEstimate>;

function DurationHint({ current }: { current: Estimate }) {
  const { t } = useTranslation();
  const { mode, gridPlan, seconds, route } = current;
  if (mode || !seconds || !Number.isFinite(seconds) || seconds <= 0) return null;
  const planned = span(seconds);
  if (!planned) return null;
  const time = t(planned.key, planned.values ?? {});
  const hint = !gridPlan && route.otherStart ? t("create.launch.otherStart", { time }) : undefined;
  return <span className="cr-duration mono tabnum" title={hint} aria-label={hint}>{time}</span>;
}

export function MainButton({ launch, formula, estimate }: { launch: Launch; formula?: { text: string; id: string }; estimate?: Estimate }) {
  const { t } = useTranslation();
  const submitting = useCreate((s) => s.submitting || s.preparingCanvas);
  const refused = useCreate((s) => s.submitError !== null);
  const receipt = !submitting && !refused && !launch.listOpen && launch.receipt;
  const status = useCreate((s) => receipt && receipt.task !== null
    ? s.tasks.find((task) => task.id === receipt.task)?.units[0]?.status : null);
  const confirmed = receipt && status !== "error" && status !== "cancelled" && status !== undefined;
  const message = submitting ? t("batching.sending") : confirmed ? t(status === "running" || status === "done" ? "batching.started" : "batching.queued") : "";
  const SendIcon = submitting ? Loader2 : refused ? TriangleAlert : confirmed ? Check : ArrowUp;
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
  const [shown, swapping] = useSwap(formula ? "" : label);
  const off = launch.stops.length > 0;
  const button = (
    <button
      type="button" className={`cr-main gap-2${off ? " off" : ""}`} disabled={!formula && submitting} aria-disabled={submitting} aria-busy={submitting} aria-label={submitting ? t("batching.sending") : time ? `${launch.name} · ${time}` : launch.name}
      onKeyDown={event => { if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); }}
      aria-describedby={formula?.id} aria-expanded={off ? launch.listOpen : undefined} onClick={(event) => { if (!submitting && event.detail <= 1) launch.go({ ahead: event.shiftKey }); }}
    >
      {formula ? <SendIcon className="cr-send" size={21} strokeWidth={confirmed ? 3 : 2} aria-hidden="true" />
        : <span className={swapping ? "sw" : ""}>{shown}</span>}
    </button>
  );
  return (
    <span className="cr-split">
      {estimate && !submitting && !confirmed && !off && <DurationHint current={estimate} />}
      {time && <span className="sr-only" role="timer">{time}</span>}
      {formula ? (
        <Tip text={confirmed || submitting ? null : launch.promptOnly ? t("canvas.neuralize.promptOnly") : formula.text} className="cr-send-anchor inline-flex [@media(max-width:600px)]:min-w-0 [@media(max-width:600px)]:flex-1">
          {button}
          <span className="cr-send-receipt" role="status" aria-atomic="true">{message}</span>
        </Tip>
      ) : <span className="cr-send-anchor inline-flex">
        {button}
        <span className="cr-send-receipt" role="status" aria-atomic="true">{message}</span>
      </span>}
      <ModeMenu off={off} launch={launch} />
    </span>
  );
}

export function RouteLine({ model, busy }: { model: ModelCard | undefined; busy: boolean }) {
  const estimate = useLaunchEstimate(model);
  return <LaunchRouteLine current={estimate} busy={busy} />;
}

/** The line under the main button: compact model, size, count/mode formula and estimated time. */
export function LaunchRouteLine({ current, busy, formulaId }: { current: ReturnType<typeof useLaunchEstimate>; busy: boolean; formulaId?: string }) {
  const { t } = useTranslation();
  const { mode, route, gridPlan, estimateState, seconds, formula } = current;
  const notice = useCreate((s) => s.notice);
  const variation = useCreate((s) => s.variation);
  const { total: count } = useBatch();
  const pictureModel = useCreate((s) => { const id = shownOf(s).task?.model; return id ? modelLabelById(s.models, id) : null; });
  const planned = seconds !== null && Number.isFinite(seconds) && seconds > 0 ? span(seconds) : null;
  let estimate = null;
  if (planned) {
    const time = t(planned.key, planned.values ?? {});
    estimate = time;
  } else if (estimateState === "asking") {
    estimate = t(gridPlan ? "grid.plan.asking" : "firstRun.checking");
  } else if (estimateState !== "idle") {
    estimate = t("grid.plan.timeUnknown");
  }
  const showFormula = Boolean(gridPlan || mode || count > 1);
  return (
    <div className="cr-route" data-compact={formulaId && !mode ? true : undefined}>
      {notice && <span className="cr-route-note">{t(notice.key, notice.values ?? {})}</span>}
      <span className="cr-grow" />
      {busy && <span className="cr-route-part">{t("create.launch.firstHint")}</span>}
      <span className="cr-route-part">{(ownsRecipe(mode, variation) ? pictureModel : route.model) ?? t("create.noModel")}</span>
      {route.size && <span className="cr-route-part mono">{route.size.width} × {route.size.height}</span>}
      {!mode && estimate && <span className="cr-route-part mono" role="status">{estimate}</span>}
      {!formulaId && !gridPlan && route.slower && <span className="cr-route-part warn">{t("create.withOffload")}</span>}
      <span id={formulaId} className={showFormula ? "cr-route-part" : "sr-only"}>{formula}</span>
    </div>
  );
}
