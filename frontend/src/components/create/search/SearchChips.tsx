import type { TFunction } from "i18next";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { searchOperationLabel } from "./searchLabels";
import type { WorksSearch } from "./searchStore";
import { chipsOf, type SearchChip } from "./worksQuery";

function chipLabel(t: TFunction, chip: SearchChip, modelName: (id: string) => string): string {
  const { kind, value } = chip;
  switch (kind) {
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

type SearchChipsProps = {
  store: WorksSearch;
  modelName: (id: string) => string;
  onCleared: () => void;
};

export function SearchChips({ store, modelName, onCleared }: SearchChipsProps) {
  const { t } = useTranslation();
  const state = store((current) => current.state);
  const setFilters = store((current) => current.setFilters);
  const resetFilters = store((current) => current.resetFilters);
  const chips = chipsOf(state);
  if (chips.length === 0) return null;

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5" role="group" aria-label={t("create.search.chips")}>
      {chips.map((chip) => {
        const label = chipLabel(t, chip, modelName);
        return (
          <button
            key={chip.id}
            type="button"
            className="cr-chip cr-small min-w-0 max-w-full"
            aria-label={t("create.search.removeChip", { name: label })}
            onClick={({ currentTarget }) => {
              if (chips.length === 1) {
                onCleared();
              } else {
                const next = currentTarget.nextElementSibling;
                if (next instanceof HTMLButtonElement) next.focus();
              }
              setFilters(chip.remove);
            }}
          >
            <span className="min-w-0 wrap-anywhere">{label}</span>
            <X size={14} className="shrink-0" aria-hidden="true" />
          </button>
        );
      })}
      <button type="button" className="cr-chip gh" onClick={() => {
        onCleared();
        resetFilters();
      }}>{t("create.search.reset")}</button>
    </div>
  );
}
