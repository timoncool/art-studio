import { useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { art, type ModelCard, type Plan } from "../../lib/art";
import { controlClient, type ControlEdit, type ControlKind, type ControlMap, type ControlPlan } from "../../lib/controlClient";
import { codedText } from "../../lib/errorText";
import { useEscapeLayer } from "../../lib/escape";
import { QUEUE_CHANGED, type ChangeNotice } from "../../lib/mcpBridge";
import { currentProjectVersion } from "../projects/current";

export type ControlSource = { workId: string; projectId: string | null; projectVersion: number };

type MapPreview = {
  picture: ControlMap;
  attempt: number;
  status: "loading" | "loaded" | "failed";
};

const kinds = [
  ["color", "create.frame.group.palette"],
  ["pose", "keys.action.pose-pose"],
] as const satisfies ReadonlyArray<readonly [ControlKind, string]>;

const fitLabel = {
  fits: "models.fit.fits",
  with_offload: "create.withOffload",
  does_not_fit: "create.doesNotFit",
} as const satisfies Record<Plan["fit"], string>;

const field = "block w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2 py-1.5";
const button = "rounded-lg border border-[var(--color-border)] px-3 py-1.5 disabled:opacity-50";

export default function ViewerControl({ source, lightbox, onClose }: {
  source: ControlSource;
  lightbox: RefObject<HTMLDivElement | null>;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const promptField = useRef<HTMLTextAreaElement>(null);
  const live = useRef(false);
  const [models, setModels] = useState<ModelCard[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelsAttempt, setModelsAttempt] = useState(0);
  const [kind, setKind] = useState<ControlKind>("color");
  const [model, setModel] = useState("");
  const [prompt, setPrompt] = useState("");
  const [map, setMap] = useState<MapPreview | null>(null);
  const [review, setReview] = useState<{ edit: ControlEdit; plan: ControlPlan } | null>(null);
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscapeLayer(onClose, true, true, dialog);

  const { workId, projectId, projectVersion } = source;
  useLayoutEffect(() => {
    const panel = dialog.current;
    const viewerRef = lightbox;
    const opener = document.activeElement;
    panel?.showModal();
    live.current = true;
    return () => {
      live.current = false;
      panel?.close();
      const viewer = viewerRef.current;
      if (!viewer?.isConnected) return;
      if (opener instanceof HTMLElement && viewer.contains(opener)) {
        if (document.activeElement !== opener) opener.focus({ preventScroll: true });
        if (document.activeElement === opener) return;
      }
      viewer.focus({ preventScroll: true });
    };
  }, [lightbox]);

  useLayoutEffect(() => {
    let loading = true;
    void art.models().then((cards) => {
      if (!loading || currentProjectVersion() !== projectVersion) return;
      const eligible = cards.filter((card) => !card.unavailable && card.caps.edit_by_words && card.caps.references > 0 && (
        card.family === "qwen-image-21-turbo" || card.family === "flux3-klein" || (card.family === "mock" && card.engine === "mock")
      ));
      setModels(eligible);
      if (eligible.length === 1) setModel(eligible[0].id);
    }, (problem: unknown) => {
      if (loading && currentProjectVersion() === projectVersion) setModelsError(codedText(problem));
    });
    return () => { loading = false; };
  }, [projectVersion, modelsAttempt]);

  const isCurrent = () => live.current && currentProjectVersion() === projectVersion;
  const ready = !busy && !queued && !!models?.some((card) => card.id === model) && !!prompt.trim();
  const blocked = review !== null && (review.plan.plan.fit === "does_not_fit" || review.plan.problems.some((problem) => problem.blocks));
  const canQueue = ready && !blocked && map?.status === "loaded";

  function retryModels() {
    if (modelsError === null || !isCurrent()) return;
    setModelsError(null);
    setModelsAttempt((attempt) => attempt + 1);
    promptField.current?.focus();
  }

  function finishImage(attempt: MapPreview, status: "loaded" | "failed") {
    setMap((current) => current === attempt ? { ...current, status } : current);
  }

  function retryImage() {
    setMap((current) => current?.status === "failed"
      ? { ...current, attempt: current.attempt + 1, status: "loading" }
      : current);
  }

  function clearReview() {
    setReview(null);
    setError(null);
  }

  async function preview() {
    if (!ready || !isCurrent()) return;
    clearReview();
    setBusy(true);
    try {
      const picture = map ? map.picture : await controlClient.mapCreate(kind, { work: workId });
      if (!isCurrent()) return;
      if (!map) setMap({ picture, attempt: 0, status: "loading" });
      const edit: ControlEdit = {
        kind, map_input: picture.input.id, project: projectId, mode: "reference",
        recipe: { model, prompt: prompt.trim(), operation: "edit", count: 1, source: { work: workId }, seed: crypto.getRandomValues(new Uint32Array(1))[0] },
      };
      const plan = await controlClient.plan(edit);
      if (isCurrent()) setReview({ edit, plan });
    } catch (problem: unknown) {
      if (isCurrent()) setError(codedText(problem));
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }

  async function queueReviewedEdit() {
    if (!canQueue || !review || !isCurrent()) return;
    setBusy(true);
    clearReview();
    try {
      const task = await controlClient.submit(review.edit);
      window.dispatchEvent(new CustomEvent<ChangeNotice>(QUEUE_CHANGED, { detail: { changed: "queue", task: task.id } }));
      if (isCurrent()) setQueued(true);
    } catch (problem: unknown) {
      if (isCurrent()) setError(codedText(problem));
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }

  const size = review?.plan.recipe;
  const number = new Intl.NumberFormat(i18n.resolvedLanguage);
  return (
    <dialog ref={dialog} aria-modal="true" data-block-command-palette aria-labelledby={title}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-md overflow-y-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-overlay)] p-4 text-[var(--color-text)] backdrop:bg-[color-mix(in_srgb,var(--color-bg)_70%,transparent)]">
      <h2 id={title} className="text-base font-semibold">{t("viewer.steps.asControl")}</h2>
      <fieldset disabled={busy || queued || models?.length === 0} className="my-3 grid min-w-0 grid-cols-1 gap-3">
        <label>{t("canvasRegion.operation")}
          <select value={kind} className={field} onChange={(event) => {
            const selected = kinds.find(([value]) => value === event.target.value);
            if (!selected) return;
            setKind(selected[0]);
            setMap(null);
            clearReview();
          }}>
            {kinds.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
          </select>
        </label>
        <label>{t("create.model")}
          <select value={model} className={field} disabled={!models?.length} onChange={(event) => { setModel(event.target.value); clearReview(); }}>
            <option value="" disabled>{t("create.launch.fix.chooseModel")}</option>
            {models?.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}
          </select>
        </label>
        <label>{t("canvasRegion.prompt")}
          <textarea ref={promptField} value={prompt} rows={3} className={field} onChange={(event) => { setPrompt(event.target.value); clearReview(); }} />
        </label>
      </fieldset>
      {map && <img key={map.attempt} hidden={map.status !== "loaded"} className="mx-auto max-h-52 max-w-full object-contain"
        src={art.inputUrl(map.picture.input.id) + (map.attempt ? `?retry=${map.attempt}` : "")}
        alt={t("canvasRegion.resultPreview")}
        onLoad={() => finishImage(map, "loaded")} onError={() => finishImage(map, "failed")} />}
      {map?.status === "failed" && <p role="alert">{t("viewer.failed")}</p>}
      {review && <div className="my-3 text-sm" role="status">
        <p>{t(fitLabel[review.plan.plan.fit])}</p>
        {size?.width && size.height && <p>{t("create.size")}: {number.format(size.width)} × {number.format(size.height)}</p>}
        {review.plan.problems.length > 0 && <ul>{review.plan.problems.map((problem) => <li key={`${problem.code}:${problem.when}`}>{problem.text}</li>)}</ul>}
      </div>}
      {(busy || map?.status === "loading") && <p role="status">{t("canvasRegion.stage.preparing")}</p>}
      {models === null && modelsError === null && <p role="status">{t("create.stage.loading")}</p>}
      {models?.length === 0 && <p role="status">{t("canvas.text.noModels")}</p>}
      {modelsError !== null && <p role="alert">{modelsError}</p>}
      {error && <p role="alert">{error}</p>}
      {queued && <p role="status">{t("canvasRegion.stage.queued")}</p>}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button type="button" className={button} onClick={onClose}>{t("a11y.close")}</button>
        {modelsError !== null && <button type="button" className={button} onClick={retryModels}>{t("canvas.text.retry")}</button>}
        {map?.status === "failed" && <button type="button" className={button} onClick={retryImage}>{t("canvas.text.retry")}</button>}
        {!review && !queued && <button type="button" className={button} disabled={!ready} onClick={() => void preview()}>{t("canvas.text.preview")}</button>}
        {review && <button type="button" className={button} disabled={!canQueue} onClick={() => void queueReviewedEdit()}>{t("create.enqueue")}</button>}
      </div>
    </dialog>
  );
}
