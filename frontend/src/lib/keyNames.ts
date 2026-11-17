import type { TFunction } from "i18next";
import en from "../locales/en.json";

type ActionKey = keyof typeof en.keys.action;

const named = (id: string): id is ActionKey => id in en.keys.action;

/** The name of an action in the window's language; an action of the table without a name is a defect, so it is thrown, not shown blank. */
export function actionName(t: TFunction, id: string): string {
  if (!named(id)) throw new Error(`the action ${id} has no name in the locales`);
  return t(`keys.action.${id}`);
}
