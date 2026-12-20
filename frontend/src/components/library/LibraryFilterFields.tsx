import { useTranslation } from "react-i18next";
import { artifactPresets, metricPresets, validArtifact, validMetricTag } from "../create/search/worksQuery";
import { useLibrarySearch } from "./librarySearch";
import LibraryScoreRange from "./LibraryScoreRange";

const DETECTOR_CATEGORIES = ["human_waste", "blood", "religious_hate", "copyrights", "weapons_and_military", "celebrity"] as const;

export default function LibraryFilterFields({ visible }: { visible: boolean }) {
  const { t } = useTranslation();
  const searchState = useLibrarySearch((state) => state.state);
  const applySearchState = useLibrarySearch((state) => state.applyState);
  if (!visible) return null;
  const metricOptions = metricPresets.map((tag) => ({ tag, label: t(`media.${tag}`) }));
  const metricValue = metricOptions.find((item) => item.tag === searchState.metricTag)?.label ?? searchState.metricTag ?? "";
  return <>
    <fieldset className="grid min-w-0 gap-2">
      <legend className="cr-kick">{t("libraryReview.review")}</legend>
      <select className="lb-filter-input" aria-label={t("libraryReview.review")}
        value={searchState.rating === "any" ? searchState.review ?? "any" : searchState.rating}
        onChange={(event) => {
          const value = event.currentTarget.value;
          applySearchState({ ...searchState, rating: value === "liked" || value === "disliked" ? value : "any",
            review: value === "pending" || value === "kept" ? value : undefined });
        }}>
        <option value="any">{t("libraryReview.all")}</option>
        <option value="pending">{t("libraryReview.pending")}</option>
        <option value="kept">{t("libraryReview.keptFilter")}</option>
        <option value="liked">{t("libraryReview.favorite")}</option>
        <option value="disliked">{t("libraryReview.trash")}</option>
      </select>
    </fieldset>
    <fieldset className="grid min-w-0 gap-2">
      <legend className="cr-kick">{t("libraryReview.tags")}</legend>
      <input type="search" maxLength={80} list="library-metric-tags" key={metricValue}
        className="lb-filter-input" defaultValue={metricValue} placeholder={t("semanticReview.tags")}
        aria-label={t("libraryReview.tags")}
        onChange={(event) => event.currentTarget.setCustomValidity("")}
        onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
        onBlur={(event) => {
          const input = event.currentTarget;
          const value = input.value.trim();
          const tag = metricOptions.find((item) => item.label === value)?.tag ?? value;
          if (tag && !validMetricTag(tag)) {
            input.setCustomValidity(t("semanticReview.invalidTag"));
            input.reportValidity();
            return;
          }
          if (tag !== (searchState.metricTag ?? "")) applySearchState({ ...searchState, metricTag: tag || undefined });
        }} />
      <datalist id="library-metric-tags">
        {metricOptions.map(({ tag, label }) => <option key={tag} value={label} />)}
      </datalist>
    </fieldset>
    <fieldset className="grid min-w-0 gap-2">
      <legend className="cr-kick">{t("libraryReview.prompt")}</legend>
      <input type="search" maxLength={80} className="lb-filter-input" key={searchState.promptTag ?? ""}
        defaultValue={searchState.promptTag} aria-label={t("libraryReview.prompt")}
        onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
        onBlur={(event) => {
          const promptTag = event.currentTarget.value.trim() || undefined;
          if (promptTag !== searchState.promptTag) applySearchState({ ...searchState, promptTag });
        }} />
    </fieldset>
    <fieldset className="grid min-w-0 gap-2">
      <legend className="cr-kick">{t("library.detector.level")}</legend>
      <select className="lb-filter-input" aria-label={t("library.detector.level")}
        value={searchState.detectorLevel === undefined ? "any" : String(searchState.detectorLevel)}
        onChange={(event) => {
          const value = event.currentTarget.value;
          const detectorLevel = value === "0" || value === "1" || value === "2" || value === "3" ? Number(value) as 0 | 1 | 2 | 3 : undefined;
          applySearchState({ ...searchState, detectorLevel });
        }}>
        <option value="any">{t("libraryReview.all")}</option>
        <option value="0">{t("detector.safe")}</option>
        <option value="1">{t("detector.sensitive")}</option>
        <option value="2">{t("detector.mature")}</option>
        <option value="3">{t("detector.explicit")}</option>
      </select>
    </fieldset>
    <fieldset className="grid min-w-0 gap-2">
      <legend className="cr-kick">{t("library.detector.category")}</legend>
      <select className="lb-filter-input" aria-label={t("library.detector.category")}
        value={searchState.detectorCategory ?? ""}
        onChange={(event) => applySearchState({ ...searchState, detectorCategory: event.currentTarget.value || undefined })}>
        <option value="">{t("libraryReview.all")}</option>
        {DETECTOR_CATEGORIES.map((category) => <option key={category} value={category}>{t((`detector.categoryNames.${category}`) as "detector.safe")}</option>)}
      </select>
    </fieldset>
    <fieldset className="grid min-w-0 gap-2">
      <legend className="cr-kick">{t("library.detector.artifacts")}</legend>
      <select className="lb-filter-input" aria-label={t("library.detector.artifacts")}
        value={searchState.artifact ?? ""}
        onChange={(event) => {
          const value = event.currentTarget.value;
          applySearchState({ ...searchState, artifact: validArtifact(value) ? value : undefined });
        }}>
        <option value="">{t("libraryReview.all")}</option>
        {artifactPresets.map((flag) => <option key={flag} value={flag}>{t((`library.artifacts.${flag}`) as "library.artifacts.overexposed")}</option>)}
      </select>
    </fieldset>
    <LibraryScoreRange />
  </>;
}
