import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import type { WorksSearch } from "./searchStore";
import { DEFAULTS, facetValues, ratingCounts } from "./worksQuery";

type SearchFilterGroupsProps = {
  store: WorksSearch;
  projectName: string | null;
  modelName: (id: string) => string;
  operationName: (id: string) => string;
  mode: "menu" | "sidebar";
  reviewControls?: boolean;
};

type Mode = SearchFilterGroupsProps["mode"];
type FilterOption = {
  value: string;
  label: string;
  checked: boolean;
  count: number | null;
  disabled?: boolean;
};

function FilterGroup({ label, mode, type, options, format, onChoose, children }: {
  label: string;
  mode: Mode;
  type: "radio" | "checkbox";
  options: FilterOption[];
  format: Intl.NumberFormat;
  onChoose: (value: string) => void;
  children?: ReactNode;
}) {
  const id = useId();
  const rows = options.map(({ value, label, checked, count, disabled }) => {
    const text = <><span>{label}</span>{count !== null && <small>{format.format(count)}</small>}</>;
    return mode === "menu" ? (
      <button key={value} type="button" role={type === "radio" ? "menuitemradio" : "menuitemcheckbox"}
        tabIndex={-1} aria-checked={checked} aria-disabled={disabled || undefined}
        onClick={() => { if (!disabled) onChoose(value); }}>
        {checked && <Check size={14} className="cr-menu-on" aria-hidden="true" />}
        {text}
      </button>
    ) : (
      <label key={value} className="flex items-center gap-2 has-disabled:opacity-50">
        <input type={type} name={id} value={value} checked={checked} disabled={disabled}
          onChange={() => onChoose(value)} />
        {text}
      </label>
    );
  });
  return mode === "menu" ? (
    <div role="group" aria-labelledby={id}>
      <div id={id} className="cr-menu-group" role="presentation">{label}</div>
      {rows}
      {children}
    </div>
  ) : (
    <fieldset className="grid min-w-0 gap-1">
      <legend className="cr-kick">{label}</legend>
      {rows}
      {children}
    </fieldset>
  );
}

const MODEL_LIMIT = 8;
const RATINGS = [DEFAULTS.rating, "liked", "disliked"] as const;
const DATES = [DEFAULTS.when, "today", "week", "month"] as const;

export function SearchFilterGroups({ store, projectName, modelName, operationName, mode, reviewControls }: SearchFilterGroupsProps) {
  const { t, i18n } = useTranslation();
  const state = store((current) => current.state);
  const facets = store((current) => current.facets);
  const [expanded, setExpanded] = useState(false);
  const format = new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language);
  const counts = ratingCounts(state.rating, facets);
  const models = facetValues(facets?.model ?? [], state.models);
  const visibleModels = models.filter(({ value }, index) =>
    expanded || index < MODEL_LIMIT || state.models.includes(value));
  const hiddenModelCount = models.slice(MODEL_LIMIT).filter(({ value }) => !state.models.includes(value)).length;
  const operations = facetValues(facets?.operation ?? [], state.operations);
  const setFilters = store((current) => current.setFilters);

  function toggle(key: "models" | "operations", value: string) {
    const selected = store.getState().state[key];
    setFilters({ [key]: selected.includes(value) ? selected.filter((id) => id !== value) : [...selected, value] });
  }

  function chooseRating(value: string) {
    const rating = RATINGS.find((one) => one === value);
    if (rating !== undefined && rating !== store.getState().state.rating) setFilters({ rating });
  }

  function chooseDate(value: string) {
    const when = DATES.find((one) => one === value);
    if (when !== undefined && when !== store.getState().state.when) setFilters({ when });
  }

  function chooseScope(value: string) {
    const scope = value === DEFAULTS.scope ? DEFAULTS.scope : "all";
    if (scope !== store.getState().state.scope) setFilters({ scope });
  }

  return (
    <>
      {!reviewControls && <FilterGroup label={t("create.search.group.rating")} mode={mode} type="radio" format={format}
        options={RATINGS.map((value) => ({
          value, label: value === "any" ? t("create.search.rating.any") : t(value === "liked" ? "libraryReview.favorite" : "libraryReview.trash"), checked: state.rating === value, count: counts[value],
        }))} onChoose={chooseRating} />}
      <FilterGroup label={t("create.search.group.model")} mode={mode} type="checkbox" format={format}
        options={visibleModels.map(({ value, count }) => ({
          value, label: modelName(value), checked: state.models.includes(value), count: facets ? count : null,
          disabled: facets !== null && count === 0 && !state.models.includes(value),
        }))} onChoose={(value) => toggle("models", value)}>
        {hiddenModelCount > 0 && (
          <button type="button" className={mode === "sidebar" ? "lb-models-more" : undefined}
            role={mode === "menu" ? "menuitem" : undefined} tabIndex={mode === "menu" ? -1 : undefined}
            aria-expanded={expanded} onClick={() => setExpanded((open) => !open)}>
            {expanded ? t("create.search.less") : t("create.search.more", {
              count: hiddenModelCount, formatted: format.format(hiddenModelCount),
            })}
          </button>
        )}
      </FilterGroup>
      <FilterGroup label={t("create.search.group.operation")} mode={mode} type="checkbox" format={format}
        options={operations.map(({ value, count }) => ({
          value, label: operationName(value), checked: state.operations.includes(value), count: facets ? count : null,
          disabled: facets !== null && count === 0 && !state.operations.includes(value),
        }))} onChoose={(value) => toggle("operations", value)} />
      <FilterGroup label={t("create.search.group.when")} mode={mode} type="radio" format={format}
        options={DATES.map((value) => ({
          value, label: t(`create.search.when.${value}`), checked: state.when === value, count: null,
        }))} onChoose={chooseDate} />
      {projectName !== null && (
        <FilterGroup label={t("create.search.group.project")} mode={mode} type="radio" format={format}
          options={[
            { value: DEFAULTS.scope, label: t("create.search.thisProject", { name: projectName }), checked: state.scope === DEFAULTS.scope, count: null },
            { value: "all", label: t("create.search.allWorks"), checked: state.scope === "all", count: null },
          ]} onChoose={chooseScope} />
      )}
    </>
  );
}
