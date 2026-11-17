import { rowsOf, type Action } from "./queueLogic";
import { useQueue } from "./queueStore";

/** Runs an action of a row through the store: the one place that turns an action's name into an order, for the buttons, the keys and the palette. */
export function runAction(action: Action, id: string): void {
  const queue = useQueue.getState();
  const at = rowsOf(queue.tasks, queue.asked).filter((row) => row.state === "waiting").findIndex((row) => row.id === id);
  switch (action) {
    case "stopAfter": return void queue.stop(id, "after_current");
    case "stopNow": return void queue.stop(id, "now");
    case "cancel": return void queue.cancel(id);
    case "up": return void queue.move(id, at - 1);
    case "down": return void queue.move(id, at + 1);
    case "top": return void queue.top(id);
    case "remove": return void queue.remove(id);
    case "restore": return void queue.restore(id);
    case "repeat": return void queue.repeat(id);
    case "duplicate": queue.duplicate(id); return;
    case "open": return void queue.open(id);
    case "retry": return void queue.retry(id);
    case "continue": return void queue.resumeTask(id);
    case "discard": return queue.ask({ kind: "discard", id });
  }
}
