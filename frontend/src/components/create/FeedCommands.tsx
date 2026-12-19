import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useCommands, type Command } from "../../lib/commands";
import { heard, runHandler } from "../../lib/keyStore";
import type { WorkSummary } from "../../lib/art";
import type { TaskView, UnitView } from "./createStore";
import { batchFor, cellOf, pendingOf, worksOf } from "./feedLogic";
import { branchedFrom, branchesOf } from "./promptHistory";
import { usePromptHistory } from "../projects/historyStore";
import { referencesReady, useFeed } from "./feedStore";
import { menuOf, runMenuItem } from "./pictureActions";
import { useCreate } from "./createStore";

/** The feed's actions in the command palette: what the bar, the menu and the lineage do, without the mouse. */
export default function FeedCommands({ tasks, unit, order: feedOrder, found }: {
  tasks: TaskView[]; unit: UnitView | null; order?: string[]; found?: WorkSummary[];
}) {
  const { t } = useTranslation();
  const group = t("palette.groups.create");
  const selection = useFeed((s) => s.selection);
  const hidden = useFeed((s) => s.hidden);
  const sent = useFeed((s) => s.sent);
  const feed = useFeed.getState();
  const toggleTasks = useCreate((s) => s.toggleTasks);
  const activeTask = useCreate((s) => s.activeTask);
  const prompt = useCreate((s) => s.prompt);
  const historyEmpty = usePromptHistory((s) => s.items.length === 0);
  const failedTask = tasks.find((task) => task.id === activeTask && cellOf(task).phase === "failed" && task.recipe);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const older = heard(event, "create-feed-prompt-older");
      if (!older && !heard(event, "create-feed-prompt-newer")) return;
      if (target?.tagName !== "TEXTAREA" || !target.closest(".cr-composer")) return;
      event.preventDefault();
      useFeed.getState().stepPrompt(older ? "older" : "newer");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const order = feedOrder ?? tasks.map((task) => task.id);
  const works = worksOf(tasks, selection.cells, found);
  const batch = Object.fromEntries(batchFor(works.length, referencesReady).map((item) => [item.id, item.enabled]));
  const shown = unit?.status === "done" ? unit.work : null;
  const menu = shown ? menuOf(shown).flatMap((one) => one.items) : [];
  const picture = (id: (typeof menu)[number]["id"], label: string): Command => ({
    id: `create-feed-${id}`, label, group, disabled: !menu.find((item) => item.id === id)?.enabled, run: () => { if (shown) runMenuItem(id, shown); },
  });
  const step = (label: string, id: string, run: (work: string) => unknown): Command => ({ id, label, group, disabled: !shown, run: () => { if (shown) void run(shown); } });
  useCommands("create-feed", [
    { id: "create-feed-search", action: "feed-search", label: t("create.search.open"), group, run: () => runHandler("feed-search") },
    { id: "create-feed-all", action: "feed-select-all", label: t("create.feed.cmd.selectAll"), group, disabled: order.length === 0, run: () => feed.selectEvery(order) },
    { id: "create-feed-clear", action: "feed-clear-selection", label: t("create.feed.cmd.clear"), group, disabled: selection.cells.length === 0, run: () => feed.clearSelection() },
    { id: "create-feed-sel-like", label: t("create.feed.cmd.like"), group, disabled: !batch.like, run: () => { void feed.markWorks(works, "favorite"); } },
    { id: "create-feed-sel-dislike", label: t("create.feed.cmd.dislike"), group, disabled: !batch.dislike, run: () => { void feed.markWorks(works, "disliked"); } },
    { id: "create-feed-sel-reference", label: t("create.feed.cmd.reference"), group, disabled: !batch.reference, run: () => feed.takeAsReference(works) },
    { id: "create-feed-sel-download", label: t("create.feed.cmd.download"), group, disabled: !batch.download, run: () => feed.saveWorks(works) },
    { id: "create-feed-sel-remove", label: t("create.feed.cmd.remove"), group, disabled: !batch.remove, run: () => { feed.removeWorks(works); feed.clearSelection(); } },
    { id: "create-feed-undo", label: t("create.feed.undo"), group, disabled: pendingOf(hidden, sent).length === 0, run: () => feed.undoRemove() },
    { id: "create-feed-density", label: t("create.feed.density"), group, run: () => feed.toggleDensity() },
    { id: "create-feed-tasks", label: t("rail.library"), group, run: toggleTasks },
    { id: "create-feed-tasks-show", label: t("keys.showPanel", { name: t("rail.library") }), group, run: () => { if (!useCreate.getState().tasksOpen) toggleTasks(); } },
    step(t("create.feed.step.repeat"), "create-feed-repeat", (work) => feed.repeatStep(work)),
    step(t("create.feed.step.branch"), "create-feed-branch", (work) => feed.branchFrom(work)),
    { id: "create-feed-retry", label: t("create.feed.retry"), group, disabled: !failedTask, run: () => { if (failedTask?.recipe) void useCreate.getState().enqueue(failedTask.recipe, failedTask.units[0]?.size); } },
    { id: "create-feed-prompt-older", label: t("create.feed.promptOlder"), group, disabled: historyEmpty, run: () => feed.stepPrompt("older") },
    { id: "create-feed-prompt-newer", label: t("create.feed.promptNewer"), group, run: () => feed.stepPrompt("newer") },
    { id: "create-feed-prompt-parent", label: t("create.feed.promptParent"), group, disabled: branchedFrom(tasks, prompt) === null, run: () => feed.promptParent() },
    ...branchesOf(tasks, prompt).slice(0, 8).map((text, index): Command => ({
      id: `create-feed-prompt-branch-${index}`, label: t("create.feed.promptBranch", { text }), group, run: () => useCreate.getState().set({ prompt: text }),
    })),
    picture("editor", t("create.feed.menu.editor")),
    picture("similar", t("create.feed.step.similar")),
    picture("prompt", t("create.feed.menu.prompt")),
    picture("promptOnly", t("create.feed.menu.promptOnly")),
    picture("seed", t("create.feed.menu.seed")),
    picture("size", t("create.feed.menu.size")),
    picture("upscale", t("create.feed.menu.upscale")),
    picture("extend", t("create.feed.menu.extend")),
    picture("reference", t("create.feed.menu.reference")),
    picture("zones", t("create.feed.menu.zones")),
    picture("open", t("create.feed.menu.open")),
    picture("gallery", t("create.feed.menu.gallery")),
    picture("copy", t("create.feed.menu.copy")),
    picture("download", t("create.feed.menu.download")),
    picture("remove", t("create.feed.menu.remove")),
  ]);
  return null;
}
