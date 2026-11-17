import i18n from "./i18n";
import { art, type Task } from "./art";

/** Queues one picture of `prompt` on the local model of `family`: the way the first run and the "Getting started" strip make an example. */
export async function startExample(family: string, prompt: string): Promise<Task> {
  const models = await art.models();
  const card = models.find((model) => model.family === family && model.place === "local" && !model.unavailable);
  if (!card) throw new Error(i18n.t("firstRun.notReady"));
  return art.create({ model: card.id, prompt, count: 1 });
}
