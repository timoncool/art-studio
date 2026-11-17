import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { sizeFor, type ModelCard } from "../../lib/art";
import { useCommands } from "../../lib/commands";
import { openSettings } from "../../lib/settingsNav";
import { sfxEnabled } from "../../lib/sfx";
import { mainLabel, sameAsTask, type MainLabel } from "./createLogic";
import { useCreate, type TaskView } from "./createStore";
import { blocking, launchProblems } from "./launch";
import { fourVariants, pickStartFile, refineShown, repeatExactly, repeatSettings, shownWork, varyNow } from "./launchActions";
import { problemsOf, useSections, type Problem } from "./sections";
import { shownOf } from "./taskViews";

const LABEL_KEYS = {
  go: "create.go", again: "create.again", enqueue: "create.enqueue", upscale: "create.upscale", extend: "create.extend",
  vary: "create.launch.vary", refine: "create.launch.refine",
} as const satisfies Record<MainLabel, string>;

/** The time now, read again every second while `active`. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

/** The end of a task is told by a system notification only when the person let the window show them; asked once, at a launch. */
function askToNotify() {
  if (!sfxEnabled() || typeof Notification === "undefined" || Notification.permission !== "default") return;
  Notification.requestPermission().catch((problem: unknown) => console.warn("[create] the notification permission was not asked:", problem));
}

export type Launch = {
  label: string;
  /** The button's name for a screen reader: the label and every reason it does not launch. */
  name: string;
  problems: Problem[];
  stops: Problem[];
  listOpen: boolean;
  closeList: () => void;
  go: (options?: { ahead?: boolean }) => void;
};

/** The main button's state: what it is called now, what stops it, and the press itself. */
export function useLaunch({ model, task, busy, focusPrompt, shake }: {
  model: ModelCard | undefined; task: TaskView | null; busy: boolean; focusPrompt: () => void; shake: () => void;
}): Launch {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const variation = useCreate((s) => s.variation);
  const prompt = useCreate((s) => s.prompt);
  const aspect = useCreate((s) => s.aspect);
  const count = useCreate((s) => s.count);
  const plan = useCreate((s) => s.plan);
  const sides = useCreate((s) => s.sides);
  const start = useCreate((s) => s.start);
  const submitting = useCreate((s) => s.submitting);
  const hasPicture = useCreate((s) => { const { unit } = shownOf(s); return unit?.status === "done" && !!unit.work; });
  const set = useCreate((s) => s.set);
  const submit = useCreate((s) => s.submit);
  const press = useCreate((s) => s.press);
  useSections((s) => s.revision);
  const [listOpen, setListOpen] = useState(false);
  const problems = launchProblems(
    { mode, variation, model, prompt, plan, sides, hasStart: !!start || hasPicture, sections: problemsOf(model) },
    { openPanel: () => set({ panelOpen: true }), openModels: () => openSettings("models"), focusPrompt, useSize: (size) => void submit(size), pickStart: pickStartFile },
  );
  const stops = blocking(problems);
  const size = model ? sizeFor(model, aspect) : null;
  const base = t(LABEL_KEYS[mainLabel({ mode, busy, again: sameAsTask(task, { prompt, model: model?.id ?? null, count, size }) })]);
  const label = stops.length ? t("create.launch.problems", { label: base, count: stops.length }) : base;
  const reasons = stops.map((problem) => t(problem.words.key, problem.words.values ?? {})).join("; ");
  const go = (options: { ahead?: boolean } = {}) => {
    if (submitting) return;
    if (stops.length) {
      setListOpen(true);
      if (stops.some((problem) => problem.id === "empty-prompt")) {
        shake();
        focusPrompt();
      }
      return;
    }
    askToNotify();
    void press(options);
  };
  return { label, name: reasons ? `${label}: ${reasons}` : label, problems, stops, listOpen: listOpen && problems.length > 0, closeList: () => setListOpen(false), go };
}

const KINDS = { slight: "create.launch.variation.slight", strong: "create.launch.variation.strong", alike: "create.launch.variation.alike" } as const;

/** Every launch of the screen as a command of the palette. */
export function useLaunchCommands(launch: Launch) {
  const { t } = useTranslation();
  const has = useCreate((s) => { const { unit } = shownOf(s); return unit?.status === "done" && !!unit.work; });
  const group = t("create.launch.group");
  const onShown = (run: (work: string) => void) => () => { const shown = shownWork(); if (shown) run(shown.work); };
  useCommands("create-launch", [
    { id: "create-go", label: launch.label, group, run: () => launch.go() },
    { id: "create-first", label: t("create.launch.first"), group, run: () => launch.go({ ahead: true }) },
    ...(["slight", "strong", "alike"] as const).map((kind) => ({
      id: `create-vary-${kind}`, label: `${t("create.launch.vary")}: ${t(KINDS[kind])}`, group, disabled: !has, run: () => void varyNow(kind),
    })),
    { id: "create-four", label: t("create.launch.fourVariants"), group, disabled: !has, run: onShown((work) => void fourVariants(work)) },
    { id: "create-exact", label: t("create.launch.repeatExactly"), group, disabled: !has, run: onShown((work) => void repeatExactly(work)) },
    { id: "create-settings", label: t("create.launch.repeatSettings"), group, disabled: !has, run: onShown((work) => void repeatSettings(work)) },
    { id: "create-refine", label: t("create.launch.refine"), group, disabled: !has, run: refineShown },
    { id: "create-refine-file", label: t("create.launch.refineFile"), group, run: pickStartFile },
  ]);
}
