import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Undo2, X } from "lucide-react";
import { useCommands } from "../../../../lib/commands";
import { useStore } from "../../../../store";
import { useCreate } from "../../createStore";
import Picker from "./Picker";
import { useLora } from "./store";
import "./lora.css";

const NOTICE_MS = 8000;

function Notice() {
  const { t } = useTranslation();
  const notice = useLora((s) => s.notice);
  const undo = useLora((s) => s.undo);
  const dismiss = useLora((s) => s.dismiss);
  const id = notice?.id;
  useEffect(() => {
    if (id === undefined) return;
    const timer = window.setTimeout(dismiss, NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [id, dismiss]);
  if (!notice) return null;
  const names = notice.names.join(", ");
  const text = notice.kind === "mixed"
    ? t("lora.notice.mixed", { names, back: notice.backNames.join(", ") })
    : t(`lora.notice.${notice.kind}`, { names });
  return (
    <div className="lr-toast" role="status" aria-live="polite">
      <span>{text}</span>
      <button type="button" className="cr-chip" onClick={undo}><Undo2 size={14} />{t("lora.undo")}</button>
      <button type="button" className="cr-icon lr-x" title={t("a11y.close")} aria-label={t("a11y.close")} onClick={dismiss}><X size={14} /></button>
    </div>
  );
}

/** What lives beside the form's row while the row is closed: the picker, the notice of a model switch and the palette commands. */
export default function Host() {
  const { t } = useTranslation();
  const picker = useLora((s) => s.picker);
  const count = useLora((s) => s.entries.length);
  const canTake = useCreate((s) => s.models.find((card) => card.id === s.modelId)?.caps.lora === true);
  const group = t("create.layer.lora");
  useCommands("lora", [
    {
      id: "lora-add", action: "prompt-lora", label: t("lora.cmd.add"), group, disabled: !canTake,
      run: () => { useStore.getState().setSection("create"); useLora.getState().open(false); },
    },
    { id: "lora-clear", label: t("lora.cmd.clear"), group, disabled: count === 0, run: () => useLora.getState().clear() },
  ]);
  return (
    <>
      {picker && <Picker quick={picker.quick} />}
      <Notice />
    </>
  );
}
