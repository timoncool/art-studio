import { useTranslation } from "react-i18next";
import type { Work } from "../../lib/art";
import { showInLibrary } from "../library/libraryNav";

type WorkParentProps = { parent: NonNullable<Work["parent"]> };

const RELATION_KEYS = [
  ["create", "create.chain.create"],
  ["refine", "create.chain.refine"],
  ["fill", "create.chain.fill"],
  ["edit", "create.chain.edit"],
  ["upscale", "create.chain.upscale"],
  ["extend", "create.chain.extend"],
  ["region_edit", "viewer.parent.regionEdit"],
  ["variation", "viewer.parent.variation"],
] as const;
const RELATIONS = new Map<string, (typeof RELATION_KEYS)[number][1]>(RELATION_KEYS);

export default function WorkParent({ parent }: WorkParentProps) {
  const { t } = useTranslation();
  if (!/^[a-z0-9_-]{1,128}$/i.test(parent.work)) return null;

  const shortId = parent.work.length > 10 ? `${parent.work.slice(0, 10)}…` : parent.work;
  return (
    <section className="lx-section">
      <div className="lx-head">
        <span className="lx-label">{t("viewer.parent.title")}</span>
        <button type="button" className="lx-link" onClick={() => showInLibrary(parent.work)}>
          {t("viewer.parent.open")}
        </button>
      </div>
      <p className="lx-note">{t(RELATIONS.get(parent.relation) ?? "viewer.parent.unknown")} · <bdi className="mono">{shortId}</bdi></p>
    </section>
  );
}
