import { Type } from "lucide-react";
import PromptVoice from "../../voice/PromptVoice";
import { useEffect, useImperativeHandle, type Ref, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../../lib/api";
import { art, ArtError, type ModelCard } from "../../../lib/art";
import type { CanvasTab } from "../canvasStore";
import { acceptTextResult, applyText, fontFamilies, stageText, stageTextRefinement, type StagedTextResult } from "./adjustApi";
import { DEFAULT_TEXT, readText, startTextSession, type TextDraft, type TextSession, type TextStyle } from "./adjustState";

type Panel = { kind: "text" | "refine"; draft: TextDraft; session: TextSession };
type EditorProps = { panel: Panel; close(): void };
const button = "cr-chip cr-small";
const fields = "grid grid-cols-2 gap-2";
const field = "grid min-w-0 gap-1";
const input = "cr-input w-full min-w-0";
const numericStyles = [
  ["size", 1, 512, 0.1], ["weight", 100, 900, 1], ["tracking", -512, 512, 0.1],
  ["lineSpacing", 0.25, 8, 0.05], ["outline", 0, 128, 1], ["opacity", 0, 1, 0.01],
] as const;

function TextProblem({ problem }: { problem: unknown }) {
  const { t } = useTranslation();
  const code = problem instanceof ArtError || problem instanceof ApiError ? problem.code : "canvas_operation_failed";
  const detail = problem instanceof ArtError ? problem.message : problem instanceof ApiError ? problem.detail : "";
  const text = code === "canvas_stale_action" ? t("canvas.stale")
    : code === "text_source_incompatible" ? t("canvas.text.incompatible")
    : code === "text_mask_empty" ? t("canvas.text.empty")
    : detail || t("canvas.text.failed", { code });
  return <p role="alert">{text}</p>;
}

function BlobPreview({ png, label }: { png: Blob; label: string }) {
  const element = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const image = element.current;
    if (!image) return;
    const url = URL.createObjectURL(png);
    image.src = url;
    return () => URL.revokeObjectURL(url);
  }, [png]);
  return <img ref={element} alt={label} className="block max-h-40 max-w-full object-contain bg-[var(--color-surface-2)]" />;
}

function useTextAction(session: TextSession) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>(null);
  const [aborted, setAborted] = useState(false);
  const running = useRef(false);
  useEffect(() => {
    const changed = () => setAborted(true);
    session.signal.addEventListener("abort", changed);
    return () => session.signal.removeEventListener("abort", changed);
  }, [session]);
  const run = async (action: () => Promise<void>) => {
    if (running.current || session.signal.aborted) return;
    running.current = true;
    setBusy(true);
    setProblem(null);
    try { await action(); }
    catch (cause) { if (!session.signal.aborted) setProblem(cause); }
    finally {
      running.current = false;
      if (!session.signal.aborted) setBusy(false);
    }
  };
  const stale = aborted || session.signal.aborted;
  return { busy: busy && !stale, problem, stale, run };
}

function NumberField({ label, value, min, max, step, change }: {
  label: string; value: number; min: number; max: number; step: number; change(value: number): void;
}) {
  return <label className={field}>{label}
    <input className={input} type="number" defaultValue={value} min={min} max={max} step={step}
      onChange={event => {
        const next = event.currentTarget.valueAsNumber;
        if (Number.isFinite(next) && next >= min && next <= max && (step !== 1 || Number.isInteger(next))) change(next);
      }}
      onBlur={event => { event.currentTarget.value = String(value); }} />
  </label>;
}

function FontFamily({ value, initial, signal, change }: {
  value: string; initial: string; signal: AbortSignal; change(value: string): void;
}) {
  const { t } = useTranslation();
  const [families, setFamilies] = useState<string[] | null>();
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const request = AbortSignal.any([signal, controller.signal]);
    void fontFamilies(request).then(
      names => { if (!request.aborted) setFamilies(names.length ? names : null); },
      () => { if (!request.aborted) setFamilies(null); },
    );
    return () => controller.abort();
  }, [signal]);

  const catalog = !typing && families;
  const outside = catalog ? [...new Set([value, initial])].filter(name => !catalog.includes(name)) : [];
  return (
    <div className={field}>
      <label className={field}>{t("canvas.text.family")}
        {catalog ? (
          <select className={input} value={value} onChange={event => change(event.currentTarget.value)}>
            {outside.map(name => (
              <option key={name} value={name} disabled={!name}>
                {name ? t("canvas.text.fontOutsideList", { family: name }) : t("canvas.text.family")}
              </option>
            ))}
            {catalog.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        ) : (
          <input className={input} value={value} onChange={event => change(event.currentTarget.value)}
            onFocus={() => setTyping(true)} onBlur={() => setTyping(false)} />
        )}
      </label>
      {!signal.aborted && families == null && <small role="status">
        {t(families === null ? "canvas.text.fontsUnavailable" : "canvas.text.fontsLoading")}
      </small>}
    </div>
  );
}

function TextEditor({ panel, close }: EditorProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(panel.draft);
  const [preview, setPreview] = useState<{ draft: TextDraft; snapshot: Awaited<ReturnType<typeof stageText>> }>();
  const { busy, problem, stale, run } = useTextAction(panel.session);
  const content = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { content.current?.focus(); }, []);
  const valid = draft.text.trim() !== "" && draft.style.opacity > 0 && draft.style.family.trim() !== "";
  const shown = preview?.draft === draft && !stale ? preview.snapshot : undefined;
  const save = (commit: boolean) => void run(async () => {
    if (!valid) return;
    const snapshot = shown ?? await stageText(panel.session, draft);
    if (commit) {
      await applyText(panel.session, snapshot);
      close();
    } else setPreview({ draft, snapshot });
  });
  const style = (values: Partial<TextStyle>) => setDraft({ ...draft, style: { ...draft.style, ...values } });
  const anchor = (key: "x" | "y", next: number) => setDraft({ ...draft, anchor: { ...draft.anchor, [key]: next } });

  return <>
    <fieldset className="grid min-w-0 gap-2" disabled={busy || stale}>
      <legend>{t("canvas.text.title")}</legend>
      <label className={field}>{t("canvas.text.content")}
        <textarea ref={content} className={input} rows={3} value={draft.text}
          onChange={event => setDraft({ ...draft, text: event.currentTarget.value })} />
      </label>
      <div className={fields}>
        {(["x", "y"] as const).map(key => <NumberField key={key} label={t(`canvas.text.${key}`)} value={draft.anchor[key]}
          min={-2147483648} max={2147483647} step={1} change={next => anchor(key, next)} />)}
      </div>
      <NumberField label={t("canvas.text.boxWidth")} min={1} max={8192} step={1} value={draft.boxWidth}
        change={boxWidth => setDraft({ ...draft, boxWidth })} />
      <details className="min-w-0">
        <summary className="cursor-pointer">{t("canvas.properties")}</summary>
        <div className="mt-2 grid gap-2">
          <FontFamily value={draft.style.family} initial={panel.draft.style.family} signal={panel.session.signal}
            change={family => style({ family })} />
          <div className={fields}>
            {numericStyles.map(([key, min, max, step]) => <NumberField key={key} label={t(`canvas.text.${key}`)}
              value={draft.style[key]} min={min} max={max} step={step} change={next => style({ [key]: next })} />)}
          </div>
          <div className={fields}>
            <label className={field}>{t("canvas.text.align")}
              <select className={input} value={draft.style.align} onChange={event => {
                const align = event.currentTarget.value;
                if (align === "left" || align === "center" || align === "right") style({ align });
              }}>
                {(["left", "center", "right"] as const).map(align =>
                  <option key={align} value={align}>{t(`canvas.text.${align}`)}</option>)}
              </select>
            </label>
            <label className={field}>{t("canvas.text.colour")}
              <input type="color" value={draft.style.colour} onChange={event => style({ colour: event.currentTarget.value })} />
            </label>
          </div>
          <label><input type="checkbox" checked={draft.style.italic}
            onChange={event => style({ italic: event.currentTarget.checked })} /> {t("canvas.text.italic")}</label>
        </div>
      </details>
      {shown && <BlobPreview png={shown.png} label={t("canvas.text.preview")} />}
      <div className="flex flex-wrap gap-1">
        <button type="button" className={button} disabled={!valid} onClick={() => save(false)}>{t("canvas.text.preview")}</button>
        <button type="button" className={button} disabled={!valid} onClick={() => save(true)}>{t("canvas.text.apply")}</button>
      </div>
    </fieldset>
    {(busy || stale || !!problem) && (
      stale ? <p role="alert">{t("canvas.stale")}</p>
        : busy ? <p role="status">{t("canvas.working")}</p> : <TextProblem problem={problem} />
    )}
    <button type="button" className={button + " justify-self-start"} onClick={close}>{t("common.cancel")}</button>
  </>;
}

function RefineEditor({ panel, close }: EditorProps) {
  const { t } = useTranslation();
  const [models, setModels] = useState<ModelCard[]>();
  const [loadError, setLoadError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [modelId, setModelId] = useState("");
  const [prompt, setPrompt] = useState("");
  const promptId = useId();
  const [strength, setStrength] = useState(0.5);
  const [results, setResults] = useState<StagedTextResult[]>([]);
  const { busy, problem, stale, run } = useTextAction(panel.session);
  const picker = useRef<HTMLSelectElement>(null);
  const model = models?.find(card => card.id === modelId);
  const maximum = model?.caps.max_refine_strength ?? 1;
  const canRefine = !!model && maximum > 0 && strength > 0;

  useEffect(() => {
    let alive = true;
    const { signal } = panel.session;
    void art.models().then(cards => {
      if (alive && !signal.aborted) setModels(cards.filter(card => !card.unavailable && card.caps.refine));
    }, (cause: unknown) => {
      if (alive && !signal.aborted) setLoadError(cause);
    });
    return () => { alive = false; };
  }, [panel.session, attempt]);
  useEffect(() => { if (models) picker.current?.focus(); }, [models]);

  const refine = () => void run(async () => {
    if (!canRefine || !model) return;
    setResults(await stageTextRefinement(panel.session, panel.draft, { model: model.id, prompt, strength: Math.min(strength, maximum) }));
  });
  const accept = (result: StagedTextResult) => void run(async () => {
    await acceptTextResult(panel.session, result, t("canvas.text.result"));
    close();
  });
  return <>
    {loadError && !stale ? <div className="grid gap-1">
      <TextProblem problem={loadError} />
      <button type="button" className={button + " justify-self-start"} onClick={() => {
        setLoadError(null);
        setAttempt(value => value + 1);
      }}>{t("canvas.text.retry")}</button>
    </div> : null}
    {!models && !loadError && !stale && <p role="status">{t("canvas.working")}</p>}
    {models && models.length === 0 && <p role="status">{t("canvas.text.noModels")}</p>}
    {models && models.length > 0 && <fieldset className="grid min-w-0 gap-2" disabled={busy || stale || results.length > 0}>
      <legend>{t("canvas.text.refine")}</legend>
      <label className={field}>{t("canvas.text.model")}
        <select ref={picker} className={input} value={modelId} onChange={event => setModelId(event.currentTarget.value)}>
          <option value="">{t("canvas.text.chooseModel")}</option>
          {models.map(card => <option key={card.id} value={card.id}>{card.name}</option>)}
        </select>
      </label>
      <div className={field}>
        <div className="flex items-center justify-between gap-1">
          <label htmlFor={promptId}>{t("canvas.text.prompt")}</label>
          <PromptVoice value={prompt} onChange={setPrompt} label={t("canvas.text.prompt")}
            fieldKey={JSON.stringify(["refine-text", panel.session.tab.incarnation, panel.session.layerId])}
            disabled={busy || stale || results.length > 0} />
        </div>
        <input id={promptId} className={input} value={prompt} onChange={event => setPrompt(event.currentTarget.value)} />
      </div>
      <label className={field}>{t("canvas.text.strength")}
        <input className={input} type="range" min={0} max={maximum} step={0.01} value={Math.min(strength, maximum)}
          onChange={event => setStrength(event.currentTarget.valueAsNumber)} />
      </label>
      <button type="button" className={button + " justify-self-start"} disabled={!canRefine} onClick={refine}>{t("canvas.text.refine")}</button>
    </fieldset>}
    {!stale && results.map((result, index) => <div key={result.derivative.work + index} className="grid gap-1">
      <BlobPreview png={result.png} label={t("canvas.text.result")} />
      <button type="button" className={button + " justify-self-start"} disabled={busy} onClick={() => accept(result)}>{t("canvas.text.accept")}</button>
    </div>)}
    {stale ? <p role="alert">{t("canvas.stale")}</p> : busy ? <p role="status">{t("canvas.working")}</p>
      : problem ? <TextProblem problem={problem} /> : null}
    <button type="button" className={button + " justify-self-start"} onClick={close}>{t("common.cancel")}</button>
  </>;
}

export type TextLayerEdit = (live: CanvasTab, button: HTMLButtonElement) => void;
export default function TextLayers({ tab, editRef }: {
  tab: CanvasTab; editRef?: Ref<TextLayerEdit>;
}) {
  const { t } = useTranslation();
  const [panel, setPanel] = useState<Panel>();
  const [issue, setIssue] = useState<{ layer: string | null; reason: "invalidRecipe" | "locked" | "incompatible" | "stale" }>();
  const session = useRef<TextSession | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const selected = tab.layers.find(layer => layer.id === tab.activeLayerId && layer.kind === "text");
  useEffect(() => () => session.current?.cancel(), []);
  useLayoutEffect(() => {
    if (panel || !trigger.current) return;
    (trigger.current.isConnected ? trigger.current : addTrigger.current)?.focus();
    trigger.current = null;
  }, [panel]);
  const close = () => {
    session.current?.cancel();
    session.current = null;
    setPanel(undefined);
  };
  const open = (button: HTMLButtonElement, mode: "new" | "edit" | "refine", currentTab = tab) => {
    if (panel || currentTab.incarnation !== tab.incarnation) return;
    const selected = currentTab.layers.find(layer => layer.id === currentTab.activeLayerId && layer.kind === "text");
    const fail = (reason: NonNullable<typeof issue>["reason"]) => setIssue({ layer: currentTab.activeLayerId, reason });
    let draft: TextDraft = { text: "", boxWidth: Math.min(480, tab.doc.width), style: DEFAULT_TEXT, anchor: { x: 0, y: 0 } };
    let layerId: string | null = null;
    if (mode !== "new") {
      if (!selected) return;
      if (!selected.editable) { fail("locked"); return; }
      const saved = readText(selected);
      if (!saved) { fail("invalidRecipe"); return; }
      draft = saved;
      layerId = selected.id;
    }
    if (mode === "refine" && !tab.doc.sourceWork) { fail("incompatible"); return; }
    try {
      const current = startTextSession(currentTab, layerId);
      session.current = current;
      trigger.current = button;
      setIssue(undefined);
      setPanel({ kind: mode === "refine" ? "refine" : "text", session: current, draft });
    } catch {
      fail("stale");
    }
  };
  useImperativeHandle(editRef, () => (live, trigger) => open(trigger, "edit", live));
  const reason = issue?.layer === tab.activeLayerId && issue.reason;
  return (
    <div className="cv-text-trigger grid min-w-0 gap-2">
      <div className={panel ? "hidden" : "flex flex-wrap gap-1"}>
        <button ref={addTrigger} type="button" className={button} title={t("canvas.text.add")} aria-label={t("canvas.text.add")} onClick={event => open(event.currentTarget, "new")}><Type size={15} /><span>{t("canvas.text.add")}</span></button>
        {selected && <>
          <button type="button" className={button} onClick={event => open(event.currentTarget, "edit")}>{t("canvas.text.edit")}</button>
          <button type="button" className={button} onClick={event => open(event.currentTarget, "refine")}>{t("canvas.text.refine")}</button>
        </>}
      </div>
      {!panel && reason && <p role="status">{t(reason === "stale" ? "canvas.stale" : `canvas.text.${reason}`)}</p>}
      {panel && <section id={panelId} aria-label={t(panel.kind === "text" ? "canvas.text.title" : "canvas.text.refine")}
        className="grid min-w-0 gap-2 rounded-lg border border-[var(--color-border)] p-2" onKeyDown={event => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          close();
        }}>
        {panel.kind === "text" ? <TextEditor panel={panel} close={close} /> : <RefineEditor panel={panel} close={close} />}
      </section>}
    </div>
  );
}
