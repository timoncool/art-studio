import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import { GROUPS, applyFrame, optionsOf, readFrame, type Group } from "./frame";

/** The camera card: one list per group; its words are written at the end of the prompt and read back from it. */
export default function FrameCard({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const { t } = useTranslation();
  const frame = readFrame(value);
  return (
    <div className="pf-frame" role="group" aria-label={t("create.frame.title")}>
      {GROUPS.map((group: Group) => (
        <label key={group}>
          {t(`create.frame.group.${group}`)}
          <select value={frame[group] ?? ""} onChange={(event) => onChange(applyFrame(value, { ...frame, [group]: event.target.value || null }))}>
            <option value="">{t("create.frame.none")}</option>
            {optionsOf(group).map((option) => (
              <option key={option.id} value={option.id}>{option.label ?? t(`create.frame.opt.${option.id}` as ParseKeys)}</option>
            ))}
          </select>
        </label>
      ))}
      <p>{t("create.frame.hint")}</p>
    </div>
  );
}
