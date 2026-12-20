import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Check, Copy, ImageOff } from "lucide-react";
import { art, type Operation, type Work } from "../../lib/art";
import { loadRuns } from "../../lib/runJournal";
import { appliedRows } from "../viewer/viewerLogic";
import { useQueue } from "./queueStore";
import type { Picture, QueueRow } from "./queueLogic";

function mature(work: Work) {
  const reports = [work.detector, work.metrics?.detector, ...Object.values(work.detectors ?? {}), ...Object.values(work.metrics?.detectors ?? {})];
  return reports.some(report => report?.nsfw && report.nsfw.medium + report.nsfw.explicit >= 0.5);
}

// Only expanded details and visible thumbs that need a privacy check read metadata.
const inFlight = new Map<string, Promise<Work>>();
function read(id: string) {
  const pending = inFlight.get(id);
  if (pending) return pending;
  const request = art.work(id, true).finally(() => inFlight.delete(id));
  inFlight.set(id, request);
  return request;
}

export function ResultThumb({ task, picture, count, blur }: {
  task: string; picture: Picture; count?: number; blur: boolean;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const [safe, setSafe] = useState<string>();
  const [peek, setPeek] = useState<{ left: number; top: number; size: number; root: HTMLElement }>();
  const ref = useRef<HTMLButtonElement>(null);
  const masked = blur && safe !== picture.id;
  const available = !failed && !masked;
  const label = t("queue.unit", { index: picture.index });
  const name = failed ? t("queue.resultGone") : t("queue.action.open");
  const inspect = () => {
    if (!blur) return;
    void read(picture.id).then(work => {
      if (work.id === picture.id && !mature(work)) setSafe(picture.id);
    }).catch(() => { /* Fail closed; a metadata error must not expose the image. */ });
  };
  const show = () => {
    const button = ref.current;
    const win = button?.ownerDocument.defaultView;
    if (!button || !win || !available) return;
    const r = button.getBoundingClientRect();
    const size = Math.min(320, win.innerHeight - 24, Math.max(r.left, win.innerWidth - r.right) - 24);
    if (size < 96) return;
    setPeek({ size, root: button.ownerDocument.body, left: r.right + size + 12 <= win.innerWidth ? r.right + 10 : r.left - size - 10,
      top: Math.max(8, Math.min(win.innerHeight - size - 8, r.top + (r.height - size) / 2)) });
  };
  useEffect(() => {
    const win = ref.current?.ownerDocument.defaultView;
    if (!peek || !win) return;
    const dismiss = () => setPeek(undefined);
    win.addEventListener("scroll", dismiss, true);
    win.addEventListener("resize", dismiss);
    return () => {
      win.removeEventListener("scroll", dismiss, true);
      win.removeEventListener("resize", dismiss);
    };
  }, [peek]);
  return <button ref={ref} type="button" className="qu-thumb" aria-label={name + " · " + label}
    title={failed ? name : masked ? t("library.gallery.blurMature") : undefined}
    data-blurred={masked || undefined} disabled={failed}
    onPointerEnter={e => { if (e.pointerType !== "touch") show(); }} onFocus={show}
    onPointerLeave={() => setPeek(undefined)} onBlur={() => setPeek(undefined)}
    onKeyDown={e => { if (e.key === "Escape" && peek) { e.stopPropagation(); setPeek(undefined); } }}
    onClick={() => { setPeek(undefined); void useQueue.getState().open(task, picture.id); }}>
    {failed ? <ImageOff size={16} /> : <img alt="" draggable={false} loading="lazy" decoding="async"
      src={art.thumbUrl(picture.id, 192)} onLoad={inspect} onError={() => setFailed(true)} />}
    {count !== undefined && count > 1 && <span>{count}</span>}
    {peek && available && createPortal(<img alt="" aria-hidden="true" className="qu-peek"
      src={art.thumbUrl(picture.id, 384)} style={{ top: peek.top, left: peek.left, width: peek.size, height: peek.size }}
      onError={() => setPeek(undefined)} />, peek.root)}
  </button>;
}

function CopyField({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation();
  const [result, setResult] = useState<"ok" | "error">();
  const message = useId();
  useEffect(() => {
    if (!result) return;
    const timeout = setTimeout(() => setResult(undefined), 2200);
    return () => clearTimeout(timeout);
  }, [result]);
  return <>
    <button type="button" className="qu-btn" aria-describedby={message} onClick={async () => {
      try { await navigator.clipboard.writeText(value); setResult("ok"); } catch { setResult("error"); }
    }}>
      {result === "ok" ? <Check size={14} /> : <Copy size={14} />}{label}
    </button>
    <span id={message} className={result === "error" ? "qu-error" : "sr-only"} role="status">
      {result === "ok" ? t("agent.copied") : result === "error" ? t("viewer.file.copyFailed") : ""}
    </span>
  </>;
}

const labels = {
  model: "library.model", quant: "queue.quant", size: "library.size", seed: "library.seed", steps: "create.steps",
  guidance: "viewer.guidance", sampler: "viewer.sampler", scheduler: "viewer.scheduler", time: "viewer.applied.time",
  engine: "viewer.applied.engine", loras: "viewer.applied.loras",
} as const;

function QueueFacts({ row, picture }: { row: QueueRow; picture?: Picture }) {
  const { t } = useTranslation();
  const [work, setWork] = useState<Work | null>();
  const [quant, setQuant] = useState("");
  const id = picture?.id;
  useEffect(() => {
    if (!id) return;
    let active = true;
    void read(id).then(result => {
      if (!active) return;
      if (result.id !== id) { setWork(null); return; }
      setWork(result);
      const reported = result.origin.settings?.quant;
      if (typeof reported === "string" && reported.trim()) setQuant(reported);
      // Never show the currently installed quant as if it made an older image.
      else void loadRuns(100, result.origin.model, true).then(journal => {
        if (active) setQuant(journal.runs.find(run => run.work === id)?.quant ?? "");
      }).catch(() => { /* Remote works may have no local run record. */ });
    }).catch(() => { if (active) setWork(null); });
    return () => { active = false; };
  }, [id]);
  if (id && work === undefined) return <span className="qu-line" role="status">{t("queue.loading")}</span>;
  const recipe = work?.recipe ?? row.recipe;
  const prompt = work?.prompt || recipe?.prompt || "";
  const seed = work?.origin.seed ?? picture?.seed ?? (row.units.length === 1 ? row.units[0].seed : recipe?.seed);
  const fields = new Map<string, string>();
  if (work) for (const field of appliedRows(work)) fields.set(field.key, String(field.value));
  const fallback = {
    model: recipe?.model, quant: quant || undefined, seed,
    size: recipe?.width && recipe.height ? recipe.width + " × " + recipe.height : undefined,
    steps: recipe?.steps, guidance: recipe?.guidance, sampler: recipe?.sampler, scheduler: recipe?.scheduler,
  };
  for (const [key, value] of Object.entries(fallback)) if (value != null && !fields.has(key)) fields.set(key, String(value));
  const keys = (Object.keys(labels) as (keyof typeof labels)[]).filter(key => fields.has(key));
  const parameters = JSON.stringify({ recipe, seed, ...(quant && { quant }),
    ...(work && { width: work.width, height: work.height, settings: work.origin.settings, timings: work.timings }) }, null, 2);
  return <div className="qu-facts">
    {id && !work && <span role="status" className="qu-line">{t(work === null ? "queue.resultGone" : "queue.loading")}</span>}
    {prompt && <p dir="auto">{prompt}</p>}
    {recipe?.negative && <p dir="auto">− {recipe.negative}</p>}
    <dl>
      <div><dt>{t("create.search.group.operation")}</dt><dd>{t(`queue.operation.${row.operation as Operation}`)}</dd></div>
      {keys.map(key => <div key={key}><dt>{t(labels[key])}</dt><dd>{fields.get(key)}</dd></div>)}
    </dl>
    <div className="qu-copy">
      {prompt && <CopyField label={t("queue.copyPrompt")} value={prompt} />}
      {seed != null && <CopyField label={t("queue.copySeed")} value={String(seed)} />}
      {recipe && <CopyField label={t("queue.copyParams")} value={parameters} />}
    </div>
  </div>;
}

export function ResultDetails({ row, pictures, blur }: { row: QueueRow; pictures: Picture[]; blur: boolean }) {
  const { t } = useTranslation();
  const [chosen, choose] = useState("");
  const current = pictures.find(picture => picture.id === chosen) ?? pictures[0];
  return <>
    {pictures.length > 1 && <div className="qu-pictures" role="group" aria-label={t("queue.details")}>
      {pictures.map(picture => <div key={picture.id}>
        <ResultThumb picture={picture} task={row.id} blur={blur} />
        <button type="button" className="qu-btn quiet" aria-pressed={current.id === picture.id} onClick={() => choose(picture.id)}>
          {t("queue.unit", { index: picture.index })}</button>
      </div>)}
    </div>}
    <QueueFacts key={current?.id ?? row.id} picture={current} row={row} />
  </>;
}
