import type { TFunction } from "i18next";
import type { ParamSpec } from "../../../lib/art";

export const paramName = (param: ParamSpec, lang: string) => param.label?.[lang] ?? param.label?.en ?? param.key;

/** Labels are presentation only. Unknown choices keep their exact manifest spelling. */
export function choiceName(t: TFunction, value: string): string {
  const labels = t("create.form.choiceNames", { returnObjects: true });
  return Object.hasOwn(labels, value) ? labels[value as keyof typeof labels] : value;
}
