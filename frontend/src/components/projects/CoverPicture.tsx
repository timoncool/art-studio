import { useTranslation } from "react-i18next";
import type { Cover } from "./cover";

/** What the cover place of a project card shows: its newest picture, that it has none yet, or why the picture was not read. */
export default function CoverPicture({ cover }: { cover: Cover }) {
  const { t } = useTranslation();
  if (cover.url) return <img src={cover.url} alt="" />;
  if (cover.error) return <span className="pj-cover-none" title={cover.error}>{t("projects.coverFailed", { detail: cover.error })}</span>;
  if (!cover.read) return <span className="pj-cover-none" aria-busy="true" />;
  return <span className="pj-cover-none">{t("projects.noPictures")}</span>;
}
