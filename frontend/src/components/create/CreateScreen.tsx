import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { SlidersHorizontal } from "lucide-react";
import { FAMILIES_CHANGED, QUEUE_CHANGED, useChanged, WORKS_CHANGED, type ChangeNotice } from "../../lib/mcpBridge";
import { useStore } from "../../store";
import Lightbox from "../viewer/Lightbox";
import { itemsOfTask } from "../viewer/lightboxLogic";
import { CREATE_STEPS } from "../viewer/repeat";
import { useCreate } from "./createStore";
import { useSections } from "./sections";
import { LaunchWorkActions } from "./LaunchParts";
import { useLaunchKeys } from "./useLaunch";
import { shownOf } from "./taskViews";
import { withoutWorks } from "./feedLogic";
import { useFeed } from "./feedStore";
import BatchBar from "./BatchBar";
import FeedCommands from "./FeedCommands";
import { PictureContext } from "./PictureMenu";
import Strip from "./Strip";
import Stage from "./Stage";
import Actions from "./Actions";
import Composer from "./Composer";
import Panel from "./Panel";
import ModelSwitchNotice from "./ModelSwitchNotice";
import { ConsentDialog, InstallTrouble } from "../models/FamilyBits";
import { useFamilies } from "../models/familiesStore";
import { useModelInstall } from "./useModelInstall";
import "./create.css";

const modelsInstalled = () => {
  void useFamilies.getState().load();
  void useCreate.getState().load();
};

const MODE_KEYS = { upscale: "create.keys.upscale", extend: "create.keys.extend", vary: "create.launch.keys.vary", refine: "create.launch.keys.refine" } as const;

/** The keys of the mode on screen, in the window's status line, while the screen is open. */
function useModeKeys() {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const setStatusKeys = useStore((s) => s.setStatusKeys);
  useEffect(() => {
    if (!mode) return setStatusKeys(null);
    const keys = [{ keys: "Enter", label: t(MODE_KEYS[mode]) }, { keys: "Esc", label: t("create.keys.cancel") }];
    setStatusKeys(mode === "extend" ? [...keys, { label: t("create.keys.drag") }] : keys);
  }, [mode, t, setStatusKeys]);
  useEffect(() => () => setStatusKeys(null), [setStatusKeys]);
}

export default function CreateScreen() {
  const { t } = useTranslation();
  const loaded = useCreate((s) => s.loaded);
  const loadError = useCreate((s) => s.loadError);
  const load = useCreate((s) => s.load);
  const stored = useCreate((s) => s.tasks);
  const hidden = useFeed((s) => s.hidden);
  const tasks = useMemo(() => withoutWorks(stored, hidden), [stored, hidden]);
  const chosenTask = useCreate((s) => s.activeTask);
  const activeTask = tasks.some((one) => one.id === chosenTask) ? chosenTask : tasks[0]?.id ?? null;
  const activeUnit = useCreate((s) => s.activeUnit);
  const panelOpen = useCreate((s) => s.panelOpen);
  const tasksOpen = useCreate((s) => s.tasksOpen);
  const mode = useCreate((s) => s.mode);
  const viewing = useCreate((s) => s.viewing);
  const viewingCompare = useCreate((s) => s.viewingCompare);
  const set = useCreate((s) => s.set);
  const askPlan = useCreate((s) => s.askPlan);
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const sectionsRevision = useSections((s) => s.revision);
  const planKey = useCreate((s) => [s.modelId, s.prompt.trim(), s.aspect, s.exactSize ? `${s.exactSize.width}x${s.exactSize.height}` : "", s.count, s.steps, sectionsRevision].join("|"));
  const install = useModelInstall(modelsInstalled);
  useModeKeys();
  useLaunchKeys();
  useEffect(() => () => { void useFeed.getState().flush(); }, []);
  useEffect(() => { void load(); }, [load]);
  const madeElsewhere = (notice: ChangeNotice) => {
    const known = useCreate.getState().tasks.some((one) => one.id === notice.task || one.units.some((made) => made.work === notice.work));
    if (!known && !notice.deleted) void load();
  };
  useChanged(WORKS_CHANGED, madeElsewhere);
  useChanged(QUEUE_CHANGED, madeElsewhere);
  useChanged(FAMILIES_CHANGED, () => void load());
  const asked = useRef("");
  useEffect(() => {
    if (!loaded || asked.current === planKey) return;
    const timer = window.setTimeout(() => { asked.current = planKey; void askPlan(); }, 320);
    return () => window.clearTimeout(timer);
  }, [loaded, planKey, askPlan]);
  const { task, unit } = shownOf({ tasks, activeTask, activeUnit });
  const units = tasks.flatMap((one) => one.units);
  const running = units.find((one) => one.status === "running");
  const busy = units.some((one) => one.status === "queued" || one.status === "running");
  const state = [
    panelOpen && "panel-open", tasksOpen && "tasks-open", tasks.length === 0 && "no-tasks", unit?.status === "done" && "has-result",
    mode && "editing", mode === "upscale" && "m-up", mode === "extend" && "m-out",
  ].filter(Boolean).join(" ");
  return (
    <div className={`cr-screen ${state}`}>
      <Strip tasks={tasks} active={activeTask} />
      <section className="cr-center">
        <button type="button" className="cr-chip cr-edge" aria-expanded={panelOpen} inert={panelOpen} onClick={() => set({ panelOpen: true })}><SlidersHorizontal size={16} />{t("create.settings")}</button>
        {loadError && <div className="cr-failure">{loadError}</div>}
        <BatchBar tasks={tasks} />
        <Stage task={task} unit={unit} />
        {task && unit ? <Actions task={task} unit={unit} /> : <div className="cr-under" />}
        <InstallTrouble />
        <Composer model={model} task={task} busy={busy} busyPct={running ? running.pct : null} />
      </section>
      <FeedCommands tasks={tasks} unit={unit} />
      <PictureContext />
      <Panel model={model} open={panelOpen} install={install} />
      <ModelSwitchNotice />
      <ConsentDialog onStarted={install.reload} />
      {viewing && task && (
        <Lightbox
          items={itemsOfTask(task)}
          currentId={viewing}
          steps={CREATE_STEPS}
          startCompare={viewingCompare}
          onChange={(id) => set({ viewing: id })}
          onClose={() => set({ viewing: null, viewingCompare: false })}
          actions={(item) => <LaunchWorkActions work={item.id} onPick={() => set({ viewing: null, viewingCompare: false })} />}
        />
      )}
    </div>
  );
}
