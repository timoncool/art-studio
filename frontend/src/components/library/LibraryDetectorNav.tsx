import { useTranslation } from "react-i18next";
import { metricPresets, type ArtifactFlag } from "../create/search/worksQuery";
import { useLibrarySearch } from "./librarySearch";

const LEVELS = ["safe", "sensitive", "mature", "explicit"] as const;
const PRESETS = new Set<string>(metricPresets);
const MAX_TAGS = 28;

export default function LibraryDetectorNav({ visible }: { visible: boolean }) {
  const { t, i18n } = useTranslation();
  const facets = useLibrarySearch((state) => state.facets);
  const search = useLibrarySearch((state) => state.state);
  const setFilters = useLibrarySearch((state) => state.setFilters);
  if (!visible || !facets) return null;
  const levels = facets.detector_levels ?? [];
  const categories = facets.detector_categories ?? [];
  const artifacts = facets.artifacts ?? [];
  const tags = (facets.metric_tags ?? []).filter((tag) => !PRESETS.has(tag.value)).slice(0, MAX_TAGS);
  if (levels.length === 0 && categories.length === 0 && artifacts.length === 0 && tags.length === 0) return null;
  const number = new Intl.NumberFormat(i18n.language);
  return (
    <div className="lb-detector-nav">
      {levels.length > 0 && <section className="lb-detector-group">
        <h3 className="lb-detector-title">{t("library.detector.level")}</h3>
        <div className="lb-chip-cloud">
          {levels.map(({ value, count }) => {
            const level = value as 0 | 1 | 2 | 3;
            return <button key={value} type="button" className="cr-chip cr-small lb-cloud-chip aria-pressed:border-[var(--color-accent)]!"
              aria-pressed={search.detectorLevel === level}
              onClick={() => setFilters({ detectorLevel: search.detectorLevel === level ? undefined : level })}>
              {t((`detector.${LEVELS[level] ?? "safe"}`) as "detector.safe")}
              <span className="lb-chip-count">{number.format(count)}</span>
            </button>;
          })}
        </div>
      </section>}
      {categories.length > 0 && <section className="lb-detector-group">
        <h3 className="lb-detector-title">{t("library.detector.category")}</h3>
        <div className="lb-chip-cloud">
          {categories.map(({ value, count }) => (
            <button key={value} type="button" className="cr-chip cr-small lb-cloud-chip aria-pressed:border-[var(--color-accent)]!"
              aria-pressed={search.detectorCategory === value}
              onClick={() => setFilters({ detectorCategory: search.detectorCategory === value ? undefined : value })}>
              {t((`detector.categoryNames.${value}`) as "detector.safe")}
              <span className="lb-chip-count">{number.format(count)}</span>
            </button>
          ))}
        </div>
      </section>}
      {artifacts.length > 0 && <section className="lb-detector-group">
        <h3 className="lb-detector-title">{t("library.detector.artifacts")}</h3>
        <div className="lb-chip-cloud">
          {artifacts.map(({ value, count }) => (
            <button key={value} type="button" className="cr-chip cr-small lb-cloud-chip aria-pressed:border-[var(--color-accent)]!"
              aria-pressed={search.artifact === value}
              onClick={() => setFilters({ artifact: search.artifact === value ? undefined : value as ArtifactFlag })}>
              {t((`library.artifacts.${value}`) as "library.artifacts.overexposed")}
              <span className="lb-chip-count">{number.format(count)}</span>
            </button>
          ))}
        </div>
      </section>}
      {tags.length > 0 && <section className="lb-detector-group">
        <h3 className="lb-detector-title">{t("library.detector.tagsCloud")}</h3>
        <div className="lb-chip-cloud">
          {tags.map(({ value, count }) => (
            <button key={value} type="button" className="cr-chip cr-small lb-cloud-chip aria-pressed:border-[var(--color-accent)]!"
              aria-pressed={search.metricTag === value}
              onClick={() => setFilters({ metricTag: search.metricTag === value ? undefined : value })}>
              {value}
              <span className="lb-chip-count">{number.format(count)}</span>
            </button>
          ))}
        </div>
      </section>}
    </div>
  );
}
