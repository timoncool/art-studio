import type { TFunction } from "i18next";
import { queueOperationKey, type SearchChip } from "./worksQuery";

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

export function searchChipLabel(t: TFunction, chip: SearchChip, modelName: (id: string) => string): string {
  const { kind, value } = chip;
  switch (kind) {
    case "review": return value === "kept" ? t("libraryReview.kept") : t("libraryReview.pending");
    case "metricTag": return t("libraryReview.tags") + ": " + value;
    case "promptTag": return t("libraryReview.prompt") + ": " + value;
    case "model": return modelName(value);
    case "operation": return searchOperationLabel(t, value);
    case "rating": return value === "liked" ? t("create.search.chip.liked") : t("create.search.chip.disliked");
    case "when": {
      if (value === "today") return t("create.search.chip.today");
      return value === "week" ? t("create.search.chip.week") : t("create.search.chip.month");
    }
    case "project": return t("create.search.chip.allWorks");
  }
}
