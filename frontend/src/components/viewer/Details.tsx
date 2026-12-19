import { webpRecipe } from "../../lib/webpRecipe";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import { Check, Copy, RefreshCw } from "lucide-react";
import { art } from "../../lib/art";
import { factRows, type FactKey, type FactRow, type LightboxItem } from "./lightboxLogic";
import type { WorkState } from "./useWork";
import WorkParent from "./WorkParent";
import { filterByDetector, showInLibrary } from "../library/libraryNav";
import { appliedRows, pngText, reasonOf, ViewerError, type AppliedKey, type AppliedRow } from "./viewerLogic";

const FACT_LABELS = {
  model: "library.model", size: "library.size", steps: "create.steps", seed: "library.seed",
  guidance: "viewer.guidance", sampler: "viewer.sampler", scheduler: "viewer.scheduler", made: "library.made",
} as const satisfies Record<FactKey, string>;

const APPLIED_LABELS = {
  model: "library.model", family: "viewer.applied.family", engine: "viewer.applied.engine", place: "viewer.applied.place", hash: "viewer.applied.hash",
  size: "library.size", seed: "library.seed", steps: "create.steps", guidance: "viewer.guidance", sampler: "viewer.sampler",
  scheduler: "viewer.scheduler", loras: "viewer.applied.loras", time: "viewer.applied.time", peak: "runs.col.peak",
} as const satisfies Record<AppliedKey, string>;

const IDENTITY: AppliedKey[] = ["model", "family", "engine", "place", "hash"];
const MONO: AppliedKey[] = ["size", "seed", "steps", "guidance", "hash", "time", "peak"];
const A1111 = "parameters";
const OWN = "art-studio";

function CopyButton({ text, label }: { text: string; label: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state !== "copied") return;
    const timer = window.setTimeout(() => setState("idle"), 1500);
    return () => window.clearTimeout(timer);
  }, [state]);
  const copy = () => {
    navigator.clipboard.writeText(text).then(() => setState("copied")).catch((error: unknown) => {
      console.warn("[lightbox] copy:", error);
      setState("failed");
    });
  };
  return (
    <>
      <button type="button" className="lx-mini" title={label} aria-label={label} onClick={copy}>
        {state === "copied" ? <Check size={15} /> : <Copy size={15} />}
      </button>
      <span className={state === "failed" ? "lx-note bad" : "lx-sr"} role={state === "failed" ? "alert" : "status"}>
        {state === "copied" ? t("agent.copied") : state === "failed" ? t("viewer.file.copyFailed") : ""}
      </span>
    </>
  );
}

type SimilarItem = { id: string; score: number };

function WorkSimilar({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const [items, setItems] = useState<SimilarItem[]>([]);
  useEffect(() => {
    let alive = true;
    fetch(`/works/${encodeURIComponent(id)}/similar?limit=8`)
      .then(async (answer) => {
        if (!answer.ok) return [];
        const data = await answer.json() as { works?: SimilarItem[] };
        return Array.isArray(data.works) ? data.works : [];
      })
      .then((list) => { if (alive) setItems(list); })
      .catch(() => { if (alive) setItems([]); });
    return () => { alive = false; };
  }, [id]);
  if (items.length === 0) return null;
  const percent = new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 0 });
  return (
    <section className="lx-section">
      <span className="lx-label">{t("viewer.similar.title")}</span>
      <div className="lx-similar">
        {items.map((item) => (
          <button key={item.id} type="button" className="lx-similar-item" title={t("viewer.similar.open")}
            onClick={() => showInLibrary(item.id)}>
            <img src={art.thumbUrl(item.id, 192)} alt="" loading="lazy" />
            <span>{percent.format(item.score)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

type FileText = { kind: "idle" } | { kind: "reading" } | { kind: "done"; a1111: string | null; own: string | null } | { kind: "failed"; text: string };

function FileSettings({ id }: { id: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<FileText>({ kind: "idle" });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const load = () => {
    setState({ kind: "reading" });
    fetch(art.fileUrl(id).replace(/\/display$/, "/file"))
      .then(async (answer) => {
        if (!answer.ok) throw new ViewerError("viewer.error.http", { status: answer.status });
        const blob = await answer.blob();
        const webp = await webpRecipe(blob);
        const { text, compressed } = webp ? { text: webp, compressed: [] as string[] } : pngText(new Uint8Array(await blob.arrayBuffer()));
        const unread = [A1111, OWN].find((keyword) => compressed.includes(keyword));
        if (unread) throw new ViewerError("viewer.error.compressed", { name: unread });
        const own = text[OWN];
        let pretty: string | null = null;
        if (own !== undefined) {
          try { pretty = JSON.stringify(JSON.parse(own), null, 2); } catch (error) { console.warn("[viewer] the record of the program is not JSON:", error); throw new ViewerError("viewer.error.notJson"); }
        }
        if (alive.current) setState({ kind: "done", a1111: text[A1111] ?? null, own: pretty });
      })
      .catch((error: unknown) => { if (alive.current) setState({ kind: "failed", text: reasonOf(error, t) }); });
  };
  return (
    <details className="lx-file" onToggle={(event) => { if (event.currentTarget.open && state.kind === "idle") load(); }}>
      <summary className="lx-label">{t("viewer.file.title")}</summary>
      {state.kind === "reading" && <p className="lx-note">{t("viewer.file.reading")}</p>}
      {state.kind === "failed" && (
        <div className="lx-note bad" role="alert">
          <p>{t("viewer.file.failed", { reason: state.text })}</p>
          <button type="button" className="lx-link" onClick={load}><RefreshCw size={14} />{t("viewer.info.retry")}</button>
        </div>
      )}
      {state.kind === "done" && (
        <>
          {state.a1111 === null && state.own === null && <p className="lx-note">{t("viewer.file.none")}</p>}
          {state.a1111 !== null && (
            <section className="lx-section">
              <div className="lx-head"><span className="lx-label">{t("viewer.file.a1111")}</span><CopyButton text={state.a1111} label={t("viewer.file.copyA1111")} /></div>
              <pre className="lx-code">{state.a1111}</pre>
            </section>
          )}
          {state.own !== null && (
            <section className="lx-section">
              <div className="lx-head"><span className="lx-label">{t("viewer.file.own")}</span><CopyButton text={state.own} label={t("viewer.file.copyOwn")} /></div>
              <pre className="lx-code">{state.own}</pre>
            </section>
          )}
        </>
      )}
    </details>
  );
}

function Facts({ rows, label }: { rows: { key: string; value: string; mono: boolean; name: string }[]; label?: string }) {
  if (rows.length === 0) return null;
  return (
    <section className="lx-section">
      {label && <span className="lx-label">{label}</span>}
      <dl className="lx-facts">
        {rows.map((row) => (
          <div key={row.key} className="lx-fact">
            <dt>{row.name}</dt>
            <dd className={row.mono ? "mono" : undefined}>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export type DetailsProps = {
  item: LightboxItem;
  compared?: LightboxItem;
  info: WorkState;
  /** The place of the picture among the variants of its batch, 1-based. */
  variant: { n: number; total: number } | null;
  actions?: (item: LightboxItem) => ReactNode;
  dockHandle?: {
    onDock: (side: "left" | "right") => void;
    onDrop: (startX: number, endX: number) => void;
  };
};

export default function Details({ item, compared, info, variant, actions, dockHandle }: DetailsProps) {
  const { t, i18n } = useTranslation();
  const drag = useRef<{ id: number; startX: number } | null>(null);
  const readError = item.remote ? null : info.error;
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  const number = new Intl.NumberFormat(i18n.language);
  const formatDate = (seconds: number) => date.format(new Date(seconds * 1000));
  const nameFact = ({ key, value }: FactRow) => ({ key, value, mono: key !== "model" && key !== "made", name: t(FACT_LABELS[key]) });
  const comparisonRows = (work: LightboxItem) => factRows(work, formatDate)
    .filter(({ key }) => key === "model" || key === "size" || key === "made")
    .map((row) => nameFact(row.key === "size" ? { ...row, value: `${number.format(work.width)} × ${number.format(work.height)}` } : row));
  const applied = !item.remote && info.work?.id === item.id ? appliedRows(info.work) : [];
  const prompt = info.work?.recipe.prompt ?? item.prompt;
  const named = (row: AppliedRow) => ({
    key: row.key,
    value: row.key === "peak" ? `${number.format(row.value)} ${t("units.b")} (${t(`runs.source.${row.source}`)})` : row.value,
    mono: MONO.includes(row.key),
    name: t(APPLIED_LABELS[row.key]),
  });
  const extra = actions?.(item);
  const parent = !item.remote && info.work?.id === item.id ? info.work.parent : undefined;
  return (
    <aside className="lx-panel" aria-label={t("viewer.parameters")}>
      <h2
        className={dockHandle ? "lx-label lx-dock-handle" : "lx-label lx-panel-heading"}
        tabIndex={dockHandle ? 0 : undefined}
        aria-keyshortcuts={dockHandle ? "ArrowLeft ArrowRight" : undefined}
        onKeyDown={dockHandle && ((event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          event.stopPropagation();
          dockHandle.onDock(event.key === "ArrowLeft" ? "left" : "right");
        })}
        onPointerDown={dockHandle && ((event) => {
          if (event.button !== 0 || drag.current !== null) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { id: event.pointerId, startX: event.clientX };
        })}
        onPointerUp={dockHandle && ((event) => {
          const started = drag.current;
          if (!started || started.id !== event.pointerId) return;
          drag.current = null;
          if (Math.abs(event.clientX - started.startX) >= 6) {
            dockHandle.onDrop(started.startX, event.clientX);
          }
        })}
        onPointerCancel={dockHandle && ((event) => {
          if (drag.current?.id === event.pointerId) drag.current = null;
        })}
        onLostPointerCapture={dockHandle && ((event) => {
          if (drag.current?.id === event.pointerId) drag.current = null;
        })}
      >{t("viewer.parameters")}</h2>
      {info.work?.id === item.id && info.work?.metrics && <p className="lx-note">
        {info.work.metrics.score !== undefined && <span>{t("libraryReview.score")}: {info.work.metrics.score}/100 · </span>}
        {t("media.detail")}: {info.work.metrics.detail}/100
        {info.work.metrics.prompt_tags?.length ? <span> · {t("libraryReview.prompt")}: {info.work.metrics.prompt_tags.join(", ")}</span> : null}
        {info.work.metrics.tags.map(tag => <span key={tag}> · {t(("media." + tag) as "media.dark")}</span>)}
      </p>}
      {info.work?.id === item.id && info.work.metrics?.semantic && <p className="lx-note">
        {t("semanticReview.score")}: {info.work.metrics.semantic.score.toLocaleString(i18n.language)}/100 · {info.work.metrics.semantic.model}
        {info.work.metrics.semantic.tags.length > 0 && <span className="block">{t("semanticReview.tags")}: {info.work.metrics.semantic.tags.join(", ")}</span>}
      </p>}
      {info.work?.id === item.id && (() => {
        const map = info.work.detectors ?? info.work.metrics?.detectors;
        const single = info.work.detector ?? info.work.metrics?.detector;
        const reports = map && Object.keys(map).length > 0
          ? Object.entries(map)
          : single ? [[single.preset ?? "library", single] as const] : [];
        if (reports.length === 0) return null;
        return <div className="lx-note lb-detector-details">
          {reports.map(([id, det]) => {
            const n = det.nsfw;
            const rating = n ? (n.explicit >= 0.5 ? "explicit" : n.medium + n.explicit >= 0.5 ? "mature" : n.light + n.medium + n.explicit >= 0.3 ? "sensitive" : "safe") : null;
            const tags = det.tags ?? [];
            const cats = (det.categories ?? []).filter(c => c.detected).map(c => c.category);
            const level = rating === "explicit" ? 3 : rating === "mature" ? 2 : rating === "sensitive" ? 1 : 0;
            return <div key={id} className="lb-detector-preset">
              <span className="block font-medium">{det.preset_title ?? det.preset ?? id}</span>
              {rating && <button type="button" className="cr-chip cr-small lb-meta-chip"
                onClick={() => filterByDetector({ detectorLevel: level as 0 | 1 | 2 | 3 })}>
                {t("detector.rating")}: {t(("detector." + rating) as "detector.safe")}
              </button>}
              {tags.map(x => <button key={id + "/" + x.facet + "/" + x.tag} type="button" className="cr-chip cr-small lb-meta-chip"
                title={t("library.detector.filterTag")}
                onClick={() => filterByDetector({ metricTag: x.tag })}>
                {x.facet}/{x.tag}
              </button>)}
              {cats.map(c => <button key={id + "/" + c} type="button" className="cr-chip cr-small lb-meta-chip"
                onClick={() => filterByDetector({ detectorCategory: c })}>
                {t((`detector.categoryNames.${c}`) as "detector.safe")}
              </button>)}
              {(det.boxes?.length ?? 0) > 0 && <span className="block">{t("detector.boxes")}: {det.boxes!.map(b => b.label).join(", ")}</span>}
              {det.quality && <span className="block">{t("detector.quality")}: {det.quality.mos.toLocaleString(i18n.language, { maximumFractionDigits: 1 })}/100</span>}
            </div>;
          })}
        </div>;
      })()}
      {variant && variant.total > 1 && <p className="lx-note">{t("viewer.variant", { n: variant.n, total: variant.total })}</p>}
      {compared && (
        <>
          <Facts label={t("viewer.compare.currentFacts" as ParseKeys)} rows={comparisonRows(item)} />
          <Facts label={t("viewer.compare.otherFacts" as ParseKeys)} rows={comparisonRows(compared)} />
        </>
      )}
      {prompt && (
        <section className="lx-section">
          <div className="lx-head">
            <span className="lx-label">{t("viewer.prompt")}</span>
            <CopyButton text={prompt} label={t("agent.copy")} />
          </div>
          <p className="lx-prompt">{prompt}</p>
        </section>
      )}
      {info.work?.recipe.negative && (
        <section className="lx-section">
          <span className="lx-label">{t("viewer.negative")}</span>
          <p className="lx-prompt">{info.work.recipe.negative}</p>
        </section>
      )}
      {item.remote && <Facts rows={factRows(item, formatDate).map(nameFact)} />}
      {!item.remote && !info.work && info.error === null && <p className="lx-note" role="status">{t("viewer.info.loading")}</p>}
      {readError !== null && (
        <div className="lx-note bad" role="alert">
          <p>{t("viewer.info.failed", { reason: t("viewer.error.unexpected") })}</p>
          <button type="button" className="lx-link" onClick={info.reload}><RefreshCw size={14} />{t("viewer.info.retry")}</button>
        </div>
      )}
      {info.work && <Facts label={t("viewer.applied.identity")} rows={applied.filter((row) => IDENTITY.includes(row.key)).map(named)} />}
      {info.work && <Facts label={t("viewer.applied.title")} rows={applied.filter((row) => !IDENTITY.includes(row.key)).map(named)} />}
      {!item.remote && <WorkSimilar id={item.id} />}
      {parent && parent.work !== item.id && <WorkParent parent={parent} />}
      {info.work && <FileSettings key={item.id} id={item.id} />}
      {extra && <div className="lx-actions">{extra}</div>}
    </aside>
  );
}
