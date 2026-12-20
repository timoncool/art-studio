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
    case "review": return value === "kept" ? t("libraryReview.keptFilter") : t("libraryReview.pending");
    case "metricTag": return t("libraryReview.tags") + ": " + value;
    case "promptTag": return t("libraryReview.prompt") + ": " + value;
    case "artifact": return t("library.detector.artifacts") + ": " + t((`library.artifacts.${value}`) as "library.artifacts.overexposed");
    case "detectorLevel": return t("library.detector.level") + ": " + t((`detector.${["safe", "sensitive", "mature", "explicit"][Number(value)] ?? "safe"}`) as "detector.safe");
    case "detectorCategory": return t("library.detector.category") + ": " + t((`detector.categoryNames.${value}`) as "detector.safe");
    case "minDetectorLevel": return t("library.quickActions.matureChip");
    case "maxQuality": return t("detector.quality") + " ≤ " + value;
    case "minQuality": return t("detector.quality") + " ≥ " + value;
    case "minScore": return t("libraryReview.score") + " ≥ " + value;
    case "minVisualScore": return t("semanticReview.score") + " ≥ " + value;
    case "maxScore": return t("libraryReview.score") + " ≤ " + value;
    case "maxVisualScore": return t("semanticReview.score") + " ≤ " + value;
    case "model": return modelName(value);
    case "operation": return searchOperationLabel(t, value);
    case "rating": return value === "liked" ? t("libraryReview.favorite") : t("libraryReview.trash");
    case "when": {
      if (value === "today") return t("create.search.chip.today");
      return value === "week" ? t("create.search.chip.week") : t("create.search.chip.month");
    }
    case "project": return t("create.search.chip.allWorks");
  }
}
