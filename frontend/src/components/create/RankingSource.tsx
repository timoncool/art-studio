import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../lib/art";
import { rankingSource } from "./cloudChoices";

export default function RankingSource({ models }: { models: ModelCard[] }) {
  const { t } = useTranslation();
  const date = rankingSource(models);
  if (date === null) return null;
  return <a href="https://openrouter.ai/rankings" target="_blank" rel="noopener noreferrer"
    className="text-xs text-[var(--color-muted)] underline underline-offset-2 hover:text-[var(--color-text)]">
    {t("create.cloudControls.ranking")}{date && " · " + date}
  </a>;
}
