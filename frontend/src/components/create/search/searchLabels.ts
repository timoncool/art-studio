import type { TFunction } from "i18next";
import { queueOperationKey } from "./worksQuery";

export function searchOperationLabel(t: TFunction, id: string): string {
  switch (id) {
    case "add": return t("create.search.operationLabels.add");
    case "remove": return t("create.search.operationLabels.remove");
    case "replace": return t("create.search.operationLabels.replace");
    default: {
      const key = queueOperationKey(id);
      return key === "create.feed.group.other" ? t("create.search.unknownOperation", { id }) : t(key);
    }
  }
}
