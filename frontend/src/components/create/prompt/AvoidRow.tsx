import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react";
import PromptVoice from "../../voice/PromptVoice";
import { useCreate } from "../createStore";
import { avoidReasonKey, type AvoidState } from "./avoid";
import { usePromptUi } from "./promptUi";

/** "Avoid": a collapsed row under the prompt; greyed with the reason when the model does not use a negative prompt. */
export default function AvoidRow({ state }: { state: AvoidState }) {
  const { t } = useTranslation();
  const negative = useCreate((s) => s.negative);
  const target = useCreate(s => `avoid:${s.modelId}:${s.activeTask}:${s.activeUnit}`);
  const set = useCreate((s) => s.set);
  const open = usePromptUi((s) => s.avoidOpen);
  const toggle = usePromptUi((s) => s.toggleAvoid);
  const shown = open && state.usable;
  const reason = state.usable ? null : t(avoidReasonKey[state.reason]);
  return (
    <div className={`pf-avoid${shown ? " open" : ""}`}>
      <button type="button" disabled={!state.usable} aria-expanded={shown} title={reason ?? undefined} onClick={toggle}>
        <ChevronRight size={14} />
        {t("create.prompt.avoid")}
        {negative.trim() !== "" && <span className="pf-dot" role="img" aria-label={t("create.prompt.avoidFilled")} />}
      </button>
      {shown && <span className="pf-avoid-voice">
        <PromptVoice label={t("create.prompt.avoid")} fieldKey={target} value={negative} onChange={next => set({ negative: next })} />
      </span>}
      {reason && <span className="pf-why">{reason}{negative.trim() !== "" ? ` ${t("create.prompt.avoidKept")}` : ""}</span>}
      {shown && (
        <textarea
          value={negative}
          placeholder={t("create.prompt.avoidPlaceholder")}
          aria-label={t("create.prompt.avoid")}
          onChange={(event) => set({ negative: event.target.value })}
        />
      )}
    </div>
  );
}
