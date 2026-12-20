import PromptVoice from "../voice/PromptVoice";
import { art } from "../../lib/art";
import { dragSnapshot, endSnapshotDrag } from "../assistant/imageDrag";
import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Sparkles, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useCanvas } from "../canvas/canvasStore";
import { capableModelsFor } from "./createLogic";
import { MAX_LOOPBACK_COUNT, useCreate } from "./createStore";
import { StrengthField } from "./LaunchParts";
import { captureCanvas, transformCanvas, type CanvasSnapshot } from "./neuralize";
import Popover from "./prompt/Popover";
import { stripComments } from "./prompt/syntax";
import { modelChoiceLabel } from "./modelLabel";
import { askToNotify } from "./useLaunch";
import "./canvasTransform.css";

export default function CanvasTransform({ work, original }: { work: string; original?: string }) {
  const { t } = useTranslation();
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [strength, setStrength] = useState(25);
  const [override, setPrompt] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const prompt = override ?? original ?? loaded ?? "";
  const [passes, setPasses] = useState<number | "">(1);
  const [preview, setPreview] = useState<(CanvasSnapshot & { url: string }) | null>(null);
  const [error, setError] = useState("");
  const active = useCanvas(s => s.active);
  const documentKey = useCanvas(s => s.active ? s.tabs[s.active]?.incarnation : undefined);
  const models = useCreate(s => s.models);
  const modelId = useCreate(s => s.modelId);
  const sending = useCreate(s => s.submitting || s.preparingCanvas);
  const set = useCreate(s => s.set);
  const compatible = capableModelsFor(models, "refine");
  const ready = compatible.some(card => card.id === modelId);
  const selected = models.find(card => card.id === modelId);
  const issue = error || (!active ? t("canvas.stale") :
    !compatible.length ? t("canvasRegion.reason.modelUnavailable") :
    !ready ? (selected && !selected.unavailable ? t("create.launch.problem.cantRefine", { name: selected.name }) : t("create.launch.fix.anotherModel")) :
    (preview || override !== null) && !stripComments(prompt).trim() ? t("create.launch.problem.emptyPrompt") : "");
  const title = t("canvas.neuralize.title");

  useEffect(() => {
    if (!open) return;
    let current = true;
    let url: string | undefined;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchor.current?.contains(event.target) &&
          !document.getElementById(id)?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      setOpen(false);
      anchor.current?.focus();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    if (active) void Promise.all([
      captureCanvas(active, work),
      original === undefined ? art.work(work) : null,
    ]).then(([snapshot, record]) => {
      if (!current) return;
      if (record && (record.id !== work || typeof record.prompt !== "string")) {
        setError(t("library.readFailed"));
        return;
      }
      if (record) setLoaded(record.prompt);
      url = URL.createObjectURL(snapshot.png);
      setPreview({ ...snapshot, url });
    }).catch((e: unknown) => {
      if (current) setError(e instanceof Error ? e.message : String(e));
    });
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [open, active, work, id, modelId, original, t]);

  const submit = async (ahead: boolean) => {
    if (sending || !preview || !ready || !passes || !stripComments(prompt).trim()) return;
    askToNotify();
    setError("");
    try {
      if (await transformCanvas(preview, prompt, passes, strength, ahead)) {
        setPrompt(null);
        setOpen(false);
      }
      else setError(useCreate.getState().submitError || t("canvas.stale"));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return <>
    <button ref={anchor} type="button" className="cr-act cr-transform-trigger" aria-haspopup="dialog"
      aria-expanded={open} aria-controls={open ? id : undefined} title={t("canvas.neuralize.tip")}
      onClick={() => { setError(""); setPreview(null); setOpen(!open); }}>
      <Sparkles size={16} aria-hidden />{title}<ChevronDown size={14} aria-hidden />
    </button>
    {open && <Popover id={id} anchor={anchor} className="cr-transform" role="dialog" label={title} focus>
      <div className="cr-transform-body" onKeyDown={event => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey)) {
          event.stopPropagation();
          event.preventDefault();
          if (!event.repeat) void submit(event.shiftKey);
        }
      }}>
        <div className="cr-transform-line">
          <strong>{title}</strong>
          <button type="button" className="cr-icon" aria-label={t("create.leave")} onClick={() => { setOpen(false); anchor.current?.focus(); }}><X size={16} /></button>
        </div>
        <div className="cr-transform-source">
          {preview ? <img draggable onDragStart={event => dragSnapshot(event, () => preview.png)} onDragEnd={endSnapshotDrag} src={preview.url} alt={t("create.launch.startPicture")} /> : <div aria-busy={!error} />}
          <div>
            <span>{t("canvas.neuralize.visible")} {preview && <span className="tabnum">{preview.size.width} × {preview.size.height}</span>}</span>
            <select aria-label={t("create.model")} disabled={sending || !compatible.length} value={ready && modelId ? modelId : ""}
              onChange={e => { setPreview(null); setError(""); set({ modelId: e.currentTarget.value }); }}>
              {!ready && <option disabled value="">{t("create.launch.fix.anotherModel")}</option>}
              {compatible.map(card => <option key={card.id} value={card.id}>{modelChoiceLabel(card, compatible)}</option>)}
            </select>
          </div>
        </div>
        <div className="flex min-w-0 items-start gap-2">
          <textarea className="cr-input min-w-0" rows={4} aria-label={t("canvas.neuralize.words")} placeholder={t("canvas.neuralize.words")}
            value={prompt} onChange={e => setPrompt(e.currentTarget.value)} />
          <PromptVoice fieldKey={"transform:" + work + ":" + (documentKey ?? active)} label={t("canvas.neuralize.words")}
            value={prompt} onChange={setPrompt} disabled={sending || !active} />
        </div>
        <div>
          <StrengthField local={{ value: strength, change: setStrength }} />
          <div className="cr-transform-line cr-transform-hint"><span>{t("canvas.neuralize.less")}</span><span>{t("canvas.neuralize.more")}</span></div>
        </div>
        <label className="cr-transform-line">{t("canvas.neuralize.passes")}
          <input className="cr-input tabnum" type="number" min={1} max={MAX_LOOPBACK_COUNT} value={passes}
            onFocus={e => e.currentTarget.select()}
            onChange={e => setPasses(e.currentTarget.value === "" ? "" : Math.max(1, Math.min(MAX_LOOPBACK_COUNT, Math.round(e.currentTarget.valueAsNumber) || 1)))}
            onBlur={() => { if (!passes) setPasses(1); }} />
        </label>
        {issue && <span role="alert">{issue}</span>}
        <button type="button" className="cr-main" disabled={!preview || !ready || !active || !passes || !stripComments(prompt).trim() || sending}
          onClick={e => { if (e.detail <= 1) void submit(e.shiftKey); }}><Sparkles size={16} />{t(sending ? "batching.sending" : !preview && !issue ? "canvas.neuralize.preparing" : "canvas.neuralize.run")}</button>
      </div>
    </Popover>}
  </>;
}
