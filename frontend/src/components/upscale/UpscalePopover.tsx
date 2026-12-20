import PromptVoice from "../voice/PromptVoice";
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { art, type Asset, type Work } from "../../lib/art";
import { useStore } from "../../store";
import { useModels } from "../models/modelsStore";
import { useEscapeLayer } from "../../lib/escape";
import { askToNotify } from "../create/useLaunch";
import { planUpscale, type UpscaleDraft, type UpscaleRequest, type UpscaleRestore, type UpscaleSize } from "./upscaleState";
import "./upscale.css";

type Props = {
  workId: string;
  models: ReadonlyArray<{ id: string; name: string; maxStrength?: number }>;
  initialModel?: string;
  initialFactor?: 2 | 4;
  restore?: UpscaleRestore;
  onSubmit: (request: UpscaleRequest, size: UpscaleSize, ahead: boolean) => Promise<boolean>;
  onClose: () => void;
};

type SourceRead = { id: string; attempt: number; source: Work | null };
type Submission = { id: string; status: "submitting" | "refused" };
const MODES = ["fast", "upscaler", "detail", "huge"] as const;
const FACTORS = { "1.5": 1.5, "2": 2, "4": 4 } as const;
const PIXELS_PER_MEGAPIXEL = 1_000_000;
const LARGE_OUTPUT_PIXELS = 50_000_000;
type Scale = keyof typeof FACTORS | "width" | "size" | "source_size";
const numberOf = (words: string) => words.trim() ? Number(words) : NaN;
const validWork = (work: Work, id: string) =>
  work?.id === id && Number.isSafeInteger(work.width) && Number.isSafeInteger(work.height) &&
  work.width > 0 && work.height > 0;

export default function UpscalePopover(props: Props) {
  const hasMatchingRestore = props.restore?.workId === props.workId;
  return <UpscaleDialog key={JSON.stringify([props.workId, hasMatchingRestore])} {...props} />;
}

function UpscaleDialog({ workId, models, initialModel, initialFactor = 2, restore, onSubmit, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const title = useId();
  const promptId = useId();
  const dialog = useRef<HTMLFormElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<SourceRead | null>(null);
  const [parentRead, setParentRead] = useState<SourceRead | null>(null);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const ticket = useRef<object | null>(null);
  const matchingRestore = restore?.workId === workId ? restore : undefined;
  const mismatchedRestore = Boolean(restore && !matchingRestore);
  const saved = matchingRestore?.draft;
  const savedScale = saved?.scale;
  const [mode, setMode] = useState<UpscaleDraft["mode"]>(saved?.mode ?? "fast");
  const [scale, setScale] = useState<Scale>(() => {
    if (!savedScale) return initialFactor === 4 ? "4" : "2";
    return savedScale.kind === "factor" ? `${savedScale.factor}` : savedScale.kind;
  });
  const [width, setWidth] = useState(savedScale && savedScale.kind !== "factor" ? String(savedScale.width) : "");
  const [height, setHeight] = useState(savedScale?.kind === "size" ? String(savedScale.height) : "");
  const [selectedModel, setSelectedModel] = useState(saved?.model ?? initialModel ?? "");
  const [upscaler, setUpscaler] = useState(saved?.upscaler ?? "");
  const [installed, setAssets] = useState<Asset[] | null>();
  const [assetAttempt, setAssetAttempt] = useState(0);
  const [catalogue, setCatalogue] = useState<"idle" | "loading" | "failed">("idle");
  const opening = catalogue === "loading";
  const [strength, setStrength] = useState(saved?.strength ?? 0.35);
  const [prompt, setPrompt] = useState("");
  const [tile, setTile] = useState(String(saved?.tile ?? 512));
  const [overlap, setOverlap] = useState(String(saved?.overlap ?? 64));
  const [ahead, setAhead] = useState(false);

  useEffect(() => {
    let current = true;
    void art.assets({ kind: "upscaler" }).then((list) => { if (current) setAssets(list); }, () => { if (current) setAssets(null); });
    return () => { current = false; };
  }, [assetAttempt]);

  useEffect(() => {
    let current = true;
    void art.work(workId).then((work) => {
      if (!current) return;
      setRead({ id: workId, attempt, source: validWork(work, workId) ? work : null });
    }, () => {
      if (current) setRead({ id: workId, attempt, source: null });
    });
    return () => { current = false; };
  }, [workId, attempt]);

  useEffect(() => {
    dialog.current?.focus();
    return () => { ticket.current = null; };
  }, [workId]);

  const currentRead = read?.id === workId && read.attempt === attempt ? read : null;
  const source = currentRead?.source;
  const parentId = scale === "source_size" ? source?.parent?.work : undefined;
  useEffect(() => {
    if (parentId === undefined) return;
    let current = true;
    void art.work(parentId).then((work) => {
      if (current) setParentRead({ id: parentId, attempt, source: validWork(work, parentId) ? work : null });
    }, () => {
      if (current) setParentRead({ id: parentId, attempt, source: null });
    });
    return () => { current = false; };
  }, [parentId, attempt]);

  const currentParentRead = parentRead?.id === parentId && parentRead?.attempt === attempt ? parentRead : null;
  const parent = currentParentRead?.source;
  const reference = source && parentId === undefined ? source
    : source && parent ? (parent.width >= source.width && parent.height >= source.height ? parent : source)
    : undefined;
  const sourceSize = savedScale?.kind === "source_size" ? savedScale : reference;
  const mismatchedReference = scale === "source_size" && sourceSize && reference &&
    (sourceSize.width !== reference.width || sourceSize.height !== reference.height);
  const pending = submission?.id === workId && submission.status === "submitting";
  const refused = submission?.id === workId && submission.status === "refused";
  const card = models.find(({ id }) => id === selectedModel);
  const maxStrength = card?.maxStrength ?? 1;
  const selectedStrength = matchingRestore ? strength : Math.min(strength, maxStrength);
  const exceedsCurrentStrength = matchingRestore && (mode === "detail" || mode === "huge") && card && strength > maxStrength;
  const missingSavedModel = Boolean(matchingRestore && (mode === "detail" || mode === "huge") && selectedModel && !card);
  const assets = installed == null ? installed : installed.filter((asset) => !/\.onnx$/i.test(asset.file));
  const chosenUpscaler = assets?.find(({ id }) => id === upscaler);
  const missingSavedUpscaler = Boolean(assets && matchingRestore && mode === "upscaler" && upscaler && !chosenUpscaler);
  const unsupported = missingSavedUpscaler ? installed?.find(({ id }) => id === upscaler) : undefined;
  const onlyOnnx = assets?.length === 0 && Boolean(installed?.length);
  const draftScale: UpscaleDraft["scale"] | undefined =
    scale === "source_size" ? (sourceSize && { kind: "source_size", width: sourceSize.width, height: sourceSize.height })
      : scale === "width" ? { kind: "width", width: numberOf(width) }
      : scale === "size" ? { kind: "size", width: numberOf(width), height: numberOf(height) }
      : { kind: "factor", factor: FACTORS[scale] };
  const draft: UpscaleDraft | null = draftScale ? {
    mode, model: card?.id ?? "", upscaler: chosenUpscaler?.id ?? "", strength: selectedStrength, tile: numberOf(tile), overlap: numberOf(overlap),
    scale: draftScale,
  } : null;
  const plan = source && draft && (scale !== "source_size" || reference) ? planUpscale(source, draft, reference) : null;
  const geometry = source && draft && plan && "error" in plan && plan.error !== "size"
    ? planUpscale(source, { ...draft, mode: "fast" }, reference)
    : plan;
  const target = geometry && "size" in geometry ? geometry.size : null;
  const outputPixels = target ? target.width * target.height : null;
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const format = new Intl.NumberFormat(locale);
  const formatMegapixels = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 });
  const cannotSubmit = pending || opening || mismatchedRestore || !plan || "error" in plan || Boolean(exceedsCurrentStrength);
  const close = () => { if (!ticket.current) onClose(); };
  useEscapeLayer(close);
  const openCatalogue = async () => {
    if (opening || ticket.current) return;
    const form = dialog.current;
    if (!useModels.getState().sources.some(({ id }) => id === "openmodeldb")) {
      form?.focus({ preventScroll: true });
      setCatalogue("loading");
      await useModels.getState().loadSources();
      if (dialog.current !== form) return;
      if (!useModels.getState().sources.some(({ id }) => id === "openmodeldb")) {
        setCatalogue("failed");
        return;
      }
    }
    setCatalogue("idle");
    onClose();
    useModels.getState().setTab("openmodeldb");
    useStore.getState().setSection("models");
  };

  function keepFocus(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Tab") return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
      "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)",
    ));
    const first = controls[0];
    const last = controls.at(-1);
    if (!first || !last) {
      event.preventDefault();
      event.currentTarget.focus();
      return;
    }
    const current = document.activeElement;
    if (event.shiftKey ? current === first || current === event.currentTarget : current === last || current === event.currentTarget) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (cannotSubmit || ticket.current) return;
    askToNotify();
    const sent = {};
    ticket.current = sent;
    setSubmission({ id: workId, status: "submitting" });
    dialog.current?.focus();
    const { request } = plan;
    const options = request.mode === "detail" && request.options && prompt.trim()
      ? { ...request.options, prompt }
      : request.options;
    let accepted: boolean;
    try {
      accepted = await onSubmit(options ? { ...request, options } : request, plan.size, ahead);
    } catch {
      accepted = false;
    }
    if (ticket.current !== sent) return;
    ticket.current = null;
    if (accepted) onClose();
    else setSubmission({ id: workId, status: "refused" });
  }

  return (
    <div className="fixed inset-0 z-[70] grid place-items-center glass-scrim anim-fade" onClick={(event) => {
      if (event.target === event.currentTarget) close();
    }}>
      <form ref={dialog} role="dialog" aria-modal="true" aria-labelledby={title} tabIndex={-1} noValidate
        className="upscale-popover glass-panel anim-pop" onKeyDown={keepFocus} onSubmit={(event) => void submit(event)}
        onChange={() => { if (refused) setSubmission(null); }}>
        <h2 id={title} className="font-semibold">{t("upscale.title")}</h2>
        {(!currentRead || (parentId !== undefined && !currentParentRead)) &&
          <p role="status" className="upscale-note">{t("upscale.loading")}</p>}
        {(currentRead?.source === null || currentParentRead?.source === null) && (
          <div className="upscale-feedback">
            <p role="alert">{t("upscale.sourceFailed")}</p>
            <button type="button" className="cr-chip" onClick={() => {
              dialog.current?.focus();
              setAttempt((one) => one + 1);
            }}>{t("create.prompt.retry")}</button>
          </div>
        )}
        {(mismatchedRestore || mismatchedReference) &&
          <p role="alert" className="upscale-feedback">{t("viewer.steps.cannotRepeat")}</p>}
        {source && matchingRestore?.partial && <p role="status" className="upscale-note">{t("upscale.restorePartial")}</p>}
        {source && (
          <fieldset className="upscale-fields" disabled={pending || opening}>
            <div className="upscale-pair">
              <label>
                {t("upscale.method")}
                <select className="cr-input" value={mode} onChange={(event) => setMode(event.target.value as UpscaleDraft["mode"])}>
                  {MODES.map((one) => <option key={one} value={one}>{t(`upscale.mode.${one}`)}</option>)}
                </select>
              </label>
              <label>
                {t("upscale.scaleLabel")}
                <select className="cr-input" value={scale} onChange={(event) => {
                  setParentRead(null);
                  setScale(event.target.value as Scale);
                }}>
                  <optgroup label={t("upscale.scaleMode.factor")}>
                    {Object.entries(FACTORS).map(([key, factor]) => <option key={key} value={key}>{format.format(factor) + "×"}</option>)}
                  </optgroup>
                  <option value="width">{t("upscale.scaleMode.width")}</option>
                  <option value="size">{t("upscale.scaleMode.size")}</option>
                  <option value="source_size">{t("viewer.original")}</option>
                </select>
              </label>
            </div>
            {(scale === "width" || scale === "size") && (
              <div className="upscale-pair">
                <label>{t("upscale.width")}<input className="cr-input" type="number" min={1} value={width} onChange={(event) => setWidth(event.target.value)} /></label>
                {scale === "size" && <label>{t("upscale.height")}<input className="cr-input" type="number" min={1} value={height} onChange={(event) => setHeight(event.target.value)} /></label>}
              </div>
            )}
            {(mode === "detail" || mode === "huge") && (
              <div className="upscale-pair">
                <label>
                  {t("upscale.model")}
                  <select className="cr-input" value={card?.id ?? (missingSavedModel ? selectedModel : "")}
                    onChange={(event) => setSelectedModel(event.target.value)}>
                    <option value="">{t("upscale.chooseModel")}</option>
                    {missingSavedModel && <option value={selectedModel} disabled>{t("upscale.restoreMissingModel", { model: selectedModel })}</option>}
                    {models.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
                  </select>
                </label>
                <label>
                  {t("upscale.strength")} <span className="mono">{format.format(selectedStrength)}</span>
                  <input type="range" min={Math.min(0.01, maxStrength)} max={Math.max(maxStrength, selectedStrength)} step="any" value={selectedStrength}
                    aria-label={t("upscale.strength")} onChange={(event) => setStrength(event.target.valueAsNumber)} />
                </label>
              </div>
            )}
            {mode === "upscaler" && (
              <div className="upscale-pair">
                <label>
                  {t("upscale.upscaler")}
                  <select className="cr-input" disabled={!assets?.length} value={chosenUpscaler?.id ?? (missingSavedUpscaler ? upscaler : "")}
                    onChange={(event) => setUpscaler(event.target.value)}>
                    <option value="">{t("upscale.chooseUpscaler")}</option>
                    {missingSavedUpscaler && <option value={upscaler} disabled>{unsupported?.name || t("upscale.restoreMissingUpscaler", { upscaler })}</option>}
                    {assets?.map((one) => <option key={one.id} value={one.id}>{one.sub_kind ? one.name + " (" + one.sub_kind + ")" : one.name}</option>)}
                  </select>
                </label>
                <div className="upscale-ahead">
                  {assets === undefined && <span role="status" className="upscale-note">{t("upscale.loading")}</span>}
                  {assets === null && <>
                    <span role="alert">{t("upscale.assetsFailed")}</span>
                    <button type="button" className="cr-chip" onClick={() => {
                      dialog.current?.focus({ preventScroll: true });
                      setAssets(undefined);
                      setAssetAttempt((n) => n + 1);
                    }}>{t("create.prompt.retry")}</button>
                  </>}
                  {(unsupported || onlyOnnx) && <span role="status" className="upscale-note">ONNX · {t("models.compat.notSupported")}</span>}
                  {installed?.length === 0 && <span className="upscale-note">{t("upscale.noUpscalers")}</span>}
                  <button type="button" className="cr-chip" onClick={() => void openCatalogue()} aria-busy={opening}>
                    {opening && <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden />}
                    {t("upscale.openOpenmodeldb")}
                  </button>
                  {catalogue === "failed" && <span role="alert">{t("upscale.catalogueFailed")}</span>}
                </div>
              </div>
            )}
            {mode === "detail" && (
              <div className="grid min-w-0 gap-1">
                <div className="flex items-center justify-between gap-1">
                  <label htmlFor={promptId}>{t("create.prompt.group")}</label>
                  <PromptVoice value={prompt} label={t("create.prompt.group")} onChange={setPrompt}
                    disabled={pending || opening} fieldKey={`upscale:${workId}`} />
                </div>
                <textarea id={promptId} className="cr-input" rows={2} value={prompt} onChange={(event) => setPrompt(event.target.value)} />
              </div>
            )}
            {(mode === "huge" || mode === "upscaler") && (
              <div className="upscale-pair">
                <label>{t("upscale.tile")}<input className="cr-input" type="number" min={1} max={2048} value={tile} onChange={(event) => setTile(event.target.value)} /></label>
                <label>{t("upscale.overlap")}<input className="cr-input" type="number" min={0} value={overlap} onChange={(event) => setOverlap(event.target.value)} /></label>
              </div>
            )}
            <label className="upscale-ahead"><input type="checkbox" checked={ahead} onChange={(event) => setAhead(event.target.checked)} />{t("upscale.ahead")}</label>
          </fieldset>
        )}
        {source && target && (
          <div>
            <p role="status" className="upscale-note">
              {t("upscale.dimensions", {
                width: format.format(source.width), height: format.format(source.height),
                targetWidth: format.format(target.width), targetHeight: format.format(target.height),
              })}
            </p>
            {outputPixels !== null && (
              <p role="status" className="upscale-note flex flex-wrap items-center gap-2">
                {t("upscale.megapixels", { value: formatMegapixels.format(outputPixels / PIXELS_PER_MEGAPIXEL) })}
                {outputPixels >= LARGE_OUTPUT_PIXELS && (
                  <span className="rounded-full border border-current px-2 font-medium text-[var(--color-warn)]">
                    {t("upscale.largeOutput")}
                  </span>
                )}
              </p>
            )}
          </div>
        )}
        {plan && "error" in plan && !mismatchedReference && !(plan.error === "upscaler" && !assets) &&
          <p role="status" className="upscale-feedback">{t(`upscale.error.${plan.error}`)}</p>}
        {exceedsCurrentStrength && <p role="status" className="upscale-feedback">
          {t("upscale.restoreStrength", { limit: format.format(maxStrength) })}
        </p>}
        {refused && <p role="alert" className="upscale-feedback">{t("upscale.refused")}</p>}
        <div className="upscale-actions">
          <button type="button" className="cr-chip" disabled={pending} onClick={close}>{t("common.cancel")}</button>
          <button type="submit" className="cr-main" disabled={cannotSubmit}>
            {pending && <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden="true" />}
            {t(pending ? "upscale.submitting" : "upscale.enqueue")}
          </button>
        </div>
      </form>
    </div>
  );
}
