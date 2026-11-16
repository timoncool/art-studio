import { useTranslation } from "react-i18next";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { art } from "../../lib/art";
import { useCreate, type TaskView } from "./createStore";

/** The tasks of the session, newest first: a tile each, and opened, the prompt and what it made beside it. */
export default function Strip({ tasks, active }: { tasks: TaskView[]; active: string | null }) {
  const { t } = useTranslation();
  const select = useCreate((s) => s.select);
  const recall = useCreate((s) => s.recall);
  const tasksOpen = useCreate((s) => s.tasksOpen);
  const toggleTasks = useCreate((s) => s.toggleTasks);
  const models = useCreate((s) => s.models);
  const nameOf = (id: string) => models.find((card) => card.id === id)?.name ?? id;
  return (
    <aside className="cr-strip" aria-label={t("create.tasks")} inert={tasks.length === 0}>
      <div className="cr-sh">
        <span className="cr-kick cr-st2">{t("create.tasks")}</span>
        <span className="cr-grow" />
        <button type="button" className="cr-icon" title={t("create.tasksToggle")} aria-label={t("create.tasksToggle")} aria-expanded={tasksOpen} onClick={toggleTasks}>
          {tasksOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
        </button>
      </div>
      <div className="cr-task-list">
        {tasks.map((task) => {
          const shown = task.units.find((unit) => unit.work);
          const working = task.units.some((unit) => unit.status === "queued" || unit.status === "running");
          const title = task.prompt || t(`create.operation.${task.operation === "upscale" || task.operation === "extend" ? task.operation : "create"}`);
          return (
            <button key={task.id} type="button" className="cr-tr" title={title} aria-label={title} aria-current={task.id === active} onClick={() => { select(task.id); void recall(task.id); }}>
              <span className={`cr-tk${task.id === active ? " on" : ""}${working && !shown ? " wait" : ""}`}>
                {shown?.work && <img src={art.thumbUrl(shown.work, 192)} alt="" />}
                <span className="cr-n mono">{task.units.length}</span>
              </span>
              <span className="cr-ti">
                <b>{title}</b>
                <small>{nameOf(task.model)} · {t("create.pictures", { count: task.units.length })}</small>
              </span>
            </button>
          );
        })}
      </div>
    </aside>
  );
}
