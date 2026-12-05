import { useTranslation } from "react-i18next";
import { ChevronDown, FolderOpen, LayoutGrid } from "lucide-react";
import { named } from "../../lib/a11y";
import { useCommands, type Command } from "../../lib/commands";
import { isMine, PROJECT_CHANGED, PROJECTS_CHANGED, useChanged } from "../../lib/mcpBridge";
import { keyLabel, useKeymap } from "../../lib/keyStore";
import { useStore } from "../../store";
import BoardsDialog from "./BoardsDialog";
import ProjectSwitcher from "./ProjectSwitcher";
import { useCreate } from "../create/createStore";
import { runningOf } from "./projectsLogic";
import { useProjects } from "./projectStore";
import "./projects.css";

/** The project the window works in, in the header: its name opens the switcher, the words beside it say how its autosave stands. */
export default function ProjectChip() {
  const { t } = useTranslation();
  const current = useProjects((s) => s.current);
  const status = useProjects((s) => s.status);
  const failure = useProjects((s) => s.failure);
  const switcher = useProjects((s) => s.switcher);
  const boardsOpen = useProjects((s) => s.boardsOpen);
  const setSection = useStore((s) => s.setSection);
  const projects = useProjects((s) => s.switcherProjects);
  const tasks = useCreate((s) => s.tasks);
  const running = current ? runningOf(current.id, projects, tasks) : 0;
  useKeymap();
  const switchKey = keyLabel("projects");
  useChanged(PROJECT_CHANGED, (notice) => {
    if (isMine(notice)) return;
    const store = useProjects.getState();
    if (notice.pid && notice.pid === store.current?.id && notice.rev != null) store.changedElsewhere(notice.rev, notice.by ?? null);
    void store.refresh();
  });
  useChanged(PROJECTS_CHANGED, () => void useProjects.getState().refresh());
  const group = t("projects.group");
  const store = useProjects.getState();
  const toPage = (patch: { renaming?: string | null } = {}) => {
    store.set({ page: true, ...patch });
    setSection("home");
  };
  const onCurrent = (id: string, label: string, run: (pid: string) => void): Command => ({ id, label, group, disabled: !current, run: () => { if (current) run(current.id); } });
  useCommands("projects", [
    { id: "projects-switch", label: t("projects.command.switch", { keys: switchKey }), group, run: () => store.set({ switcher: true }) },
    { id: "projects-new", label: t("projects.command.new"), group, run: () => void store.createProject().then((made) => { if (made) setSection("create"); }) },
    { id: "projects-page", label: t("projects.command.page"), group, run: () => toPage() },
    { id: "projects-home", label: t("projects.command.home"), group, run: () => { store.set({ page: false }); setSection("home"); } },
    {
      id: "projects-leave", group, disabled: !current || running > 0, run: () => void store.leave(),
      label: running > 0 ? t("projects.command.leaveRunning", { count: running }) : t("projects.command.leave"),
    },
    {
      id: "projects-leave-unsaved", group, disabled: !current || status !== "failed" || running > 0, run: () => void store.leaveUnsaved(),
      label: running > 0 ? t("projects.command.leaveUnsavedRunning", { count: running }) : t("projects.command.leaveUnsaved"),
    },
    onCurrent("projects-rename", t("projects.command.rename"), (pid) => toPage({ renaming: pid })),
    onCurrent("projects-pin", t(current?.pinned ? "projects.command.unpin" : "projects.command.pin"), (pid) => void store.pin(pid, !current?.pinned)),
    onCurrent("projects-duplicate", t("projects.command.duplicate"), (pid) => void store.duplicate(pid)),
    onCurrent("projects-export", t("projects.command.export"), (pid) => void store.exportTo(pid)),
    onCurrent("projects-boards", t("projects.command.boards"), () => store.set({ boardsOpen: true })),
  ]);
  const words = status === "failed" && failure ? t("projects.save.failedWhy", { detail: failure }) : t(`projects.save.${status}`);
  return (
    <div className="pj-chipbox">
      <button type="button" className="pj-chip" aria-haspopup="dialog" aria-expanded={switcher} title={t("projects.command.switch", { keys: switchKey })} onClick={() => store.set({ switcher: true })}>
        <FolderOpen size={14} aria-hidden="true" />
        <span className="pj-chip-name">{current?.name ?? t("projects.none")}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {current && (
        <button type="button" className="pj-x" aria-haspopup="dialog" aria-expanded={boardsOpen} {...named(t("projects.boards.open", { count: current.boards.length }))}
          onClick={() => store.set({ boardsOpen: true })}>
          <LayoutGrid size={15} />
        </button>
      )}
      {current && <span className={`pj-save ${status}`} role="status" title={words}>{words}</span>}
      {current && status === "failed" && <button type="button" className="pj-link" onClick={() => store.retrySave()}>{t("projects.save.retry")}</button>}
      {switcher && <ProjectSwitcher />}
      {boardsOpen && current && <BoardsDialog />}
    </div>
  );
}
