import PromptVoice from "../voice/PromptVoice";
import { Cloud } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { art } from "../../lib/art";
import ConfirmDialog from "../ConfirmDialog";
import { Tip } from "../Hint";
import { useCreate } from "./createStore";
import { shownOf } from "./taskViews";
import { useFeed } from "./feedStore";
import { offerLabel, preferredCloudChoice, rememberCloudChoice } from "./cloudChoices";
import RankingSource from "./RankingSource";
import { NO_SETTINGS, settingsPart } from "./form/settings";

// Edit uses an actual source, not a style reference. Keep the Create draft
// intact and use the same mandatory quote/approval path as the main button.
export default function CloudEdit({ work, canvasEditing = false, showOriginal }: {
  work: string; canvasEditing?: boolean; showOriginal?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const enabled = useCreate(s => s.cloudEdit);
  const editors = useCreate(s => s.cloudEditors);
  const pending = useCreate(s => s.submitting);
  const [model, choose] = useState<string | null>(null);
  const [prompt, type] = useState("");
  if (!enabled) return null;
  const candidates = editors.map(editor => editor.card);
  const active = editors.find(e => e.card.id === model);
  const title = t("create.cloudControls.editTitle");
  // A restored Fabric document may contain saved changes even when it isn't
  // dirty. Only quote a library work when the stage shows that exact original.
  const open = () => {
    if (canvasEditing) {
      if (!showOriginal) return;
      showOriginal();
    }
    choose(preferredCloudChoice("edit", candidates)?.id ?? "");
  };
  const confirm = () => {
    const state = useCreate.getState();
    const unit = shownOf(state).unit;
    if (canvasEditing || !active || state.submitting || !prompt.trim() || unit?.status !== "done" || unit.work !== work ||
        useFeed.getState().hidden.includes(work) || !state.cloudEdit || !state.cloudEditors.includes(active)) {
      throw new Error(t("create.cloudControls.failed"));
    }
    const { card } = active;
    const { width, height } = card.defaults;
    const settings = settingsPart(NO_SETTINGS, card, undefined);
    choose(null);
    void state.queue({ model: card.id, operation: "edit", source: { work }, prompt: prompt.trim(),
      count: 1, width, height, ...settings }, { width, height });
  };
  return <>
    <Tip text={editors.length ? title : t("create.cloudControls.noEdit")}>
      <button type="button" className="cr-act" disabled={!editors.length || pending || (canvasEditing && !showOriginal)}
        aria-label={title} aria-haspopup="dialog" onClick={open}><Cloud size={16} /></button>
    </Tip>
    {model !== null && createPortal(<ConfirmDialog title={title} message={t("create.cloudControls.editHint")}
      disabled={canvasEditing || !active || pending || !prompt.trim()} onCancel={() => choose(null)} onConfirm={confirm}
      confirmLabel={t("create.cloudControls.review")} extra={<div className="grid gap-3 max-h-[48dvh] overflow-auto">
        <label className="grid min-w-0 gap-1 text-sm">{t("create.model")}
          <select className="cr-input" value={active ? model : ""} onChange={e => {
            rememberCloudChoice("edit", e.currentTarget.value);
            choose(e.currentTarget.value);
          }}>
            {!active && <option value="" disabled>{t("create.chooseModel")}</option>}
            {editors.map(({ card }) => <option key={card.id} value={card.id}>{card.name} · {offerLabel(card, t, i18n.language)}</option>)}
          </select>
        </label>
        <RankingSource models={candidates} />
        <div className="flex gap-2">
          <img className="size-20 object-contain rounded-md" src={art.thumbUrl(work, 160)} alt={t("cloudApproval.source")} />
          <textarea className="cr-input min-w-0" style={{ height: 92 }} value={prompt}
            placeholder={t("create.cloudControls.editPrompt")} aria-label={t("create.cloudControls.editPrompt")}
            onChange={e => type(e.currentTarget.value)} />
          <PromptVoice fieldKey={"cloud-edit:" + work} label={t("create.cloudControls.editPrompt")}
            value={prompt} onChange={type} disabled={pending || canvasEditing} />
        </div>
      </div>} />, document.body)}
  </>;
}
