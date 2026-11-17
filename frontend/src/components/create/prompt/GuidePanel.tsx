import { useEffect, type RefObject } from "react";
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../../lib/art";
import { useCreate } from "../createStore";
import { GUIDE_PARTS, SENTENCE_FAMILIES, guideFamilyOf, hardwareKey } from "./guides";
import Popover from "./Popover";

/** The prompt guide of the chosen model, anchored to the field: licence, this computer, what the model is for, the shape of its prompt, how to build one, what to avoid, examples. */
export default function GuidePanel({ anchor, model, onClose, onUse }: { anchor: RefObject<HTMLElement | null>; model: ModelCard | undefined; onClose: () => void; onUse: (text: string) => void }) {
  const { t } = useTranslation();
  const plan = useCreate((s) => s.plan);
  const family = guideFamilyOf(model?.family);
  const hardware = hardwareKey(plan);
  useEffect(() => {
    const away = (event: MouseEvent) => {
      const target = event.target as Node;
      if (anchor.current?.contains(target) || (target instanceof Element && target.closest(".pf-guide"))) return;
      onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
      anchor.current?.focus();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", key, true);
    };
  }, [anchor, onClose]);
  return (
    <Popover anchor={anchor} className="pf-guide" role="dialog" label={t("create.prompt.guide")} align="right" focus>
      <div className="pf-head">
        <h3>{t("create.prompt.guideOf", { model: model?.name ?? t("create.noModel") })}</h3>
      </div>
      {family === null ? (
        <p>{t("create.guide.none")}</p>
      ) : (
        <>
          <div>
            <h4>{t("create.guide.part.licence")}</h4>
            <p>{t(`create.guide.licence.${family}`)}</p>
            <h4>{t("create.guide.part.hardware")}</h4>
            <p>{t(hardware.key as ParseKeys, { detail: hardware.detail })}</p>
          </div>
          {GUIDE_PARTS.map((part) => (
            <div key={part}>
              <h4>{t(`create.guide.part.${part}`)}</h4>
              <p>{t(`create.guide.${family}.${part}`)}</p>
              {part === "build" && SENTENCE_FAMILIES.includes(family) && <p>{t("create.guide.sentences")}</p>}
            </div>
          ))}
          <div>
            <h4>{t("create.guide.part.examples")}</h4>
            {(["ex1", "ex2"] as const).map((id) => (
              <div key={id} className="pf-ex">
                <span>{t(`create.guide.${family}.${id}`)}</span>
                <button type="button" className="cr-chip cr-small" onClick={() => { onUse(t(`create.guide.${family}.${id}`)); onClose(); }}>{t("create.prompt.useExample")}</button>
              </div>
            ))}
          </div>
        </>
      )}
    </Popover>
  );
}
