import { useTranslation } from "react-i18next";
import { useCommands, type Command } from "../../lib/commands";
import type { TaskView, UnitView } from "./createStore";
import { batchFor, worksOf } from "./feedLogic";
import { referencesReady, useFeed } from "./feedStore";
import { menuOf, runMenuItem } from "./pictureActions";
import { useCreate } from "./createStore";

/** The feed's actions in the command palette: what the bar, the menu and the lineage do, without the mouse. */
export default function FeedCommands({ tasks, unit }: { tasks: TaskView[]; unit: UnitView | null }) {
  const { t } = useTranslation();
  const group = t("palette.groups.create");
  const selection = useFeed((s) => s.selection);
  const hidden = useFeed((s) => s.hidden);
  const feed = useFeed.getState();
  const toggleTasks = useCreate((s) => s.toggleTasks);
  const order = tasks.map((task) => task.id);
  const works = worksOf(tasks, selection.cells);
  const batch = Object.fromEntries(batchFor(works.length, referencesReady).map((item) => [item.id, item.enabled]));
  const shown = unit?.status === "done" ? unit.work : null;
  const menu = shown ? menuOf(shown).flatMap((one) => one.items) : [];
  const picture = (id: (typeof menu)[number]["id"], label: string): Command => ({
    id: `create-feed-${id}`, label, group, disabled: !menu.find((item) => item.id === id)?.enabled, run: () => { if (shown) runMenuItem(id, shown); },
  });
  const step = (label: string, id: string, run: (work: string) => unknown): Command => ({ id, label, group, disabled: !shown, run: () => { if (shown) void run(shown); } });
  useCommands("create-feed", [
    { id: "create-feed-all", label: t("create.feed.cmd.selectAll"), group, disabled: order.length === 0, run: () => feed.selectEvery(order) },
    { id: "create-feed-clear", label: t("create.feed.cmd.clear"), group, disabled: selection.cells.length === 0, run: () => feed.clearSelection() },
    { id: "create-feed-sel-like", label: t("create.feed.cmd.like"), group, disabled: !batch.like, run: () => { void feed.markWorks(works, "favorite"); } },
    { id: "create-feed-sel-dislike", label: t("create.feed.cmd.dislike"), group, disabled: !batch.dislike, run: () => { void feed.markWorks(works, "disliked"); } },
    { id: "create-feed-sel-reference", label: t("create.feed.cmd.reference"), group, disabled: !batch.reference, run: () => feed.takeAsReference(works) },
    { id: "create-feed-sel-download", label: t("create.feed.cmd.download"), group, disabled: !batch.download, run: () => feed.saveWorks(works) },
    { id: "create-feed-sel-remove", label: t("create.feed.cmd.remove"), group, disabled: !batch.remove, run: () => { feed.removeWorks(works); feed.clearSelection(); } },
    { id: "create-feed-undo", label: t("create.feed.undo"), group, disabled: hidden.length === 0, run: () => feed.undoRemove() },
    { id: "create-feed-density", label: t("create.feed.density"), group, run: () => feed.toggleDensity() },
    { id: "create-feed-tasks", label: t("create.tasksToggle"), group, run: toggleTasks },
    step(t("create.feed.step.repeat"), "create-feed-repeat", (work) => feed.repeatStep(work)),
    step(t("create.feed.step.branch"), "create-feed-branch", (work) => feed.branchFrom(work)),
    picture("similar", t("create.feed.step.similar")),
    picture("upscale", t("create.feed.menu.upscale")),
    picture("extend", t("create.feed.menu.extend")),
    picture("reference", t("create.feed.menu.reference")),
    picture("open", t("create.feed.menu.open")),
    picture("download", t("create.feed.menu.download")),
    picture("remove", t("create.feed.menu.remove")),
  ]);
  return null;
}
