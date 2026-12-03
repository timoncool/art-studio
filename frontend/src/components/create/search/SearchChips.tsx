import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { searchChipLabel } from "./searchLabels";
import type { WorksSearch } from "./searchStore";
import { chipsOf } from "./worksQuery";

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
      {chips.map((chip, index) => {
        const label = searchChipLabel(t, chip, modelName);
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
                const survivor = index === chips.length - 1
                  ? currentTarget.previousElementSibling
                  : currentTarget.nextElementSibling;
                if (survivor instanceof HTMLButtonElement) survivor.focus();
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
