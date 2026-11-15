import { useEffect, useRef, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Box, ImagePlus, Maximize2, Minus, PanelRightClose, Plus, SlidersHorizontal, Square, Trash2, TriangleAlert } from "lucide-react";
import { art, ASPECTS, sizeFor, type ModelCard } from "../../lib/art";
import { useChanged, WORKS_CHANGED } from "../../lib/mcpBridge";
import Grain from "./Grain";
import { useCreate, type PlanLine, type TaskView, type UnitView } from "./createStore";
import "./create.css";

const STAGES = ["loading", "encoding", "sampling", "decoding", "upscaling", "saving"] as const;
type StageName = (typeof STAGES)[number];
const isStage = (stage: string | null): stage is StageName => STAGES.some((known) => known === stage);

function useUnitLabel() {
  const { t } = useTranslation();
  return (unit: UnitView): string => {
    if (unit.status === "queued") return unit.position ? t("create.queued", { position: unit.position }) : t("create.waiting");
    if (unit.stage === "sampling" && unit.steps > 0) return t("create.step", { step: unit.step, steps: unit.steps });
    return isStage(unit.stage) ? t(`create.stage.${unit.stage}`) : t("create.waiting");
  };
}

function Hero({ task, unit }: { task: TaskView | null; unit: UnitView | null }) {
  const { t } = useTranslation();
  const label = useUnitLabel();
  const set = useCreate((s) => s.set);
  const submit = useCreate((s) => s.submit);
  const ratio = unit && unit.size.width > 0 && unit.size.height > 0 ? unit.size.width / unit.size.height : 1;
  const working = unit?.status === "queued" || unit?.status === "running";
  const alternative = unit?.refusal.alternative;
  const room = { "--cr-ratio": ratio, "--cr-thumbs": task && task.units.length > 1 ? "108px" : "0px" } as CSSProperties;
  return (
    <div className="cr-hero" style={room}>
      {!unit && (
        <div className="cr-empty">
          <ImagePlus size={44} strokeWidth={1.5} />
          <div>
            <div className="cr-empty-title">{t("create.empty.title")}</div>
            <div className="cr-muted">{t("create.empty.hint")}</div>
          </div>
          <div className="cr-examples">
            {(["example1", "example2"] as const).map((key) => (
              <button key={key} type="button" className="cr-chip" onClick={() => set({ prompt: t(`create.empty.${key}`) })}>{t(`create.empty.${key}`)}</button>
            ))}
          </div>
        </div>
      )}
      {unit && working && (
        <>
          <Grain density={unit.frame > 0 ? 0.5 : 1} />
          {unit.frame > 0 && unit.jobId && <img key={unit.jobId} className="cr-frame" src={art.previewUrl(unit.jobId, unit.frame)} alt="" />}
          <div className="cr-progress">
            <span>{label(unit)}</span>
            <div className="cr-bar"><i style={{ width: `${unit.pct}%` }} /></div>
          </div>
        </>
      )}
      {unit?.status === "done" && unit.work && <img key={unit.work} className="cr-picture" src={art.fileUrl(unit.work)} alt={task?.prompt ?? ""} />}
      {unit && (unit.status === "error" || unit.status === "cancelled") && (
        <div className="cr-empty">
          <TriangleAlert size={36} strokeWidth={1.5} />
          <div className="cr-failure">{unit.status === "cancelled" ? t("create.cancelled") : unit.error}</div>
          {alternative && (
            <button type="button" className="cr-chip" onClick={() => void submit(alternative)}>{t("create.useSize", { width: alternative.width, height: alternative.height })}</button>
          )}
        </div>
      )}
    </div>
  );
}

function Thumbs({ task, active }: { task: TaskView; active: number }) {
  const select = useCreate((s) => s.select);
  if (task.units.length < 2) return null;
  return (
    <div className="cr-thumbs">
      {task.units.map((unit) => (
        <button
          key={unit.jobId ?? unit.work ?? unit.index}
          type="button"
          className={`cr-thumb${unit.index === active ? " on" : ""}${unit.status === "queued" || unit.status === "running" ? " wait" : ""}`}
          aria-label={`${unit.index + 1}`}
          onClick={() => select(task.id, unit.index)}
        >
          {unit.work && <img src={art.thumbUrl(unit.work, 192)} alt="" />}
          {(unit.status === "error" || unit.status === "cancelled") && <TriangleAlert size={16} />}
        </button>
      ))}
    </div>
  );
}

function Actions({ task, unit }: { task: TaskView; unit: UnitView }) {
  const { t } = useTranslation();
  const upscale = useCreate((s) => s.upscale);
  const stop = useCreate((s) => s.stop);
  const remove = useCreate((s) => s.remove);
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const working = unit.status === "queued" || unit.status === "running";
  return (
    <div className="cr-actions">
      {working && (
        <button type="button" className="cr-act" onClick={() => void stop(task.id, unit.index)}><Square size={15} />{t("create.stop")}</button>
      )}
      {unit.status === "done" && unit.work && (
        <>
          {model?.caps.upscale && (
            <button type="button" className="cr-act" onClick={() => void upscale(unit.work!)}><Maximize2 size={16} />{t("create.upscale")}</button>
          )}
          <span className="cr-size mono">{unit.size.width} × {unit.size.height}</span>
          <button type="button" className="cr-icon" title={t("create.delete")} aria-label={t("create.delete")} onClick={() => void remove(task.id, unit.index)}><Trash2 size={16} /></button>
        </>
      )}
    </div>
  );
}

function PlanText({ plan }: { plan: PlanLine }) {
  const { t } = useTranslation();
  if (plan.state === "idle") return <span className="cr-plan">{t("create.enterPrompt")}</span>;
  if (plan.state === "asking") return <span className="cr-plan">{t("create.planning")}</span>;
  if (plan.state === "refused") return <span className="cr-plan bad" title={plan.text}>{plan.text}</span>;
  const fit = plan.fit === "fits" ? t("create.fits") : plan.fit === "with_offload" ? t("create.withOffload") : t("create.doesNotFit");
  return (
    <span className={`cr-plan${plan.fit === "does_not_fit" ? " bad" : ""}`}>
      {plan.width} × {plan.height} · {fit}{plan.seconds != null ? ` · ${t("create.seconds", { seconds: Math.max(1, Math.round(plan.seconds)) })}` : ""}
    </span>
  );
}

function Composer({ model, busyPct }: { model: ModelCard | undefined; busyPct: number | null }) {
  const { t } = useTranslation();
  const prompt = useCreate((s) => s.prompt);
  const aspect = useCreate((s) => s.aspect);
  const count = useCreate((s) => s.count);
  const plan = useCreate((s) => s.plan);
  const submitting = useCreate((s) => s.submitting);
  const submitError = useCreate((s) => s.submitError);
  const set = useCreate((s) => s.set);
  const submit = useCreate((s) => s.submit);
  const ready = !!model && !model.unavailable && prompt.trim() !== "" && plan.state !== "refused" && !(plan.state === "ok" && plan.fit === "does_not_fit") && !submitting;
  return (
    <div className="cr-composer">
      {busyPct != null && <div className="cr-composer-progress" style={{ width: `${busyPct}%` }} />}
      <textarea
        value={prompt}
        placeholder={t("create.placeholder")}
        aria-label={t("create.placeholder")}
        onChange={(event) => set({ prompt: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && ready) {
            event.preventDefault();
            void submit();
          }
        }}
      />
      {submitError && <div className="cr-failure">{submitError}</div>}
      <div className="cr-row">
        <button type="button" className="cr-chip" title={t("create.settings")} onClick={() => set({ panelOpen: true })}>
          <Box size={16} />{model?.name ?? t("create.noModel")}<span className="cr-muted mono">· {aspect} · ×{count}</span>
        </button>
        <span className="cr-grow" />
        <PlanText plan={plan} />
        <button type="button" className={`cr-main${ready ? "" : " off"}`} disabled={!ready} onClick={() => void submit()}>{t("create.go")}</button>
      </div>
    </div>
  );
}

function Panel({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const models = useCreate((s) => s.models);
  const aspect = useCreate((s) => s.aspect);
  const count = useCreate((s) => s.count);
  const steps = useCreate((s) => s.steps);
  const seed = useCreate((s) => s.seed);
  const set = useCreate((s) => s.set);
  const size = model ? sizeFor(model, aspect) : null;
  const digits = (text: string) => text.replace(/\D/g, "");
  return (
    <aside className="cr-panel">
      <div className="cr-panel-head">
        <span className="cr-kick">{t("create.settings")}</span>
        <span className="cr-grow" />
        <button type="button" className="cr-icon" title={t("create.closeSettings")} aria-label={t("create.closeSettings")} onClick={() => set({ panelOpen: false })}><PanelRightClose size={16} /></button>
      </div>
      <div>
        <div className="cr-label">{t("create.model")}</div>
        <div className="cr-models">
          {models.map((card) => (
            <button key={card.id} type="button" className={`cr-model${card.id === model?.id ? " on" : ""}`} disabled={!!card.unavailable} onClick={() => set({ modelId: card.id })}>
              <span className="cr-model-mark" />
              <span className="cr-model-text">
                <b>{card.name}</b>
                <small className={card.unavailable ? "bad" : ""}>{card.unavailable ? card.unavailable.detail : card.engine_name}</small>
              </span>
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className="cr-label">{t("create.size")}{size && <span className="mono"> · {size.width} × {size.height}</span>}</div>
        <div className="cr-seg">
          {ASPECTS.map((option) => (
            <button key={option} type="button" className={option === aspect ? "on" : ""} onClick={() => set({ aspect: option })}>{option}</button>
          ))}
        </div>
      </div>
      <div className="cr-pair">
        <div>
          <div className="cr-label">{t("create.count")}</div>
          <div className="cr-stepper mono">
            <button type="button" aria-label={t("create.fewer")} disabled={count <= 1} onClick={() => set({ count: count - 1 })}><Minus size={15} /></button>
            <span>{count}</span>
            <button type="button" aria-label={t("create.more")} disabled={count >= 64} onClick={() => set({ count: count + 1 })}><Plus size={15} /></button>
          </div>
        </div>
        <div>
          <div className="cr-label">{t("create.steps")}</div>
          <input className="cr-input mono" inputMode="numeric" value={steps} placeholder={model ? String(model.defaults.steps) : ""} aria-label={t("create.steps")} onChange={(event) => set({ steps: digits(event.target.value).slice(0, 3) })} />
        </div>
      </div>
      <div>
        <div className="cr-label">{t("create.seed")}</div>
        <input className="cr-input mono" inputMode="numeric" value={seed} placeholder={t("create.seedNew")} aria-label={t("create.seed")} onChange={(event) => set({ seed: digits(event.target.value).slice(0, 15) })} />
      </div>
    </aside>
  );
}

function Strip({ tasks, active }: { tasks: TaskView[]; active: string | null }) {
  const { t } = useTranslation();
  const select = useCreate((s) => s.select);
  return (
    <aside className="cr-strip" aria-label={t("create.tasks")}>
      {tasks.map((task) => {
        const shown = task.units.find((unit) => unit.work);
        const working = task.units.some((unit) => unit.status === "queued" || unit.status === "running");
        const title = task.prompt || t(`create.operation.${task.operation === "upscale" ? "upscale" : "create"}`);
        return (
          <button key={task.id} type="button" className={`cr-task${task.id === active ? " on" : ""}${working && !shown ? " wait" : ""}`} title={title} aria-label={title} onClick={() => select(task.id)}>
            {shown?.work && <img src={art.thumbUrl(shown.work, 192)} alt="" />}
            <span className="cr-task-count mono">{task.units.length}</span>
          </button>
        );
      })}
    </aside>
  );
}

export default function CreateScreen() {
  const { t } = useTranslation();
  const loaded = useCreate((s) => s.loaded);
  const loadError = useCreate((s) => s.loadError);
  const load = useCreate((s) => s.load);
  const tasks = useCreate((s) => s.tasks);
  const activeTask = useCreate((s) => s.activeTask);
  const activeUnit = useCreate((s) => s.activeUnit);
  const panelOpen = useCreate((s) => s.panelOpen);
  const set = useCreate((s) => s.set);
  const askPlan = useCreate((s) => s.askPlan);
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const planKey = useCreate((s) => [s.modelId, s.prompt.trim(), s.aspect, s.count, s.steps].join("|"));
  useEffect(() => { void load(); }, [load]);
  useChanged(WORKS_CHANGED, (notice) => {
    const known = useCreate.getState().tasks.some((one) => one.id === notice.task || one.units.some((made) => made.work === notice.work));
    if (!known && !notice.deleted) void load();
  });
  const asked = useRef("");
  useEffect(() => {
    if (!loaded || asked.current === planKey) return;
    const timer = window.setTimeout(() => { asked.current = planKey; void askPlan(); }, 320);
    return () => window.clearTimeout(timer);
  }, [loaded, planKey, askPlan]);
  const task = tasks.find((one) => one.id === activeTask) ?? null;
  const unit = task?.units.find((one) => one.index === activeUnit) ?? task?.units[0] ?? null;
  const running = tasks.flatMap((one) => one.units).find((one) => one.status === "running");
  return (
    <div className={`cr-screen${panelOpen ? " panel-open" : ""}`}>
      {tasks.length > 0 && <Strip tasks={tasks} active={activeTask} />}
      <section className="cr-center">
        {!panelOpen && (
          <button type="button" className="cr-chip cr-edge" onClick={() => set({ panelOpen: true })}><SlidersHorizontal size={16} />{t("create.settings")}</button>
        )}
        {loadError && <div className="cr-failure">{loadError}</div>}
        <div className="cr-stage">
          <Hero task={task} unit={unit} />
          {task && <Thumbs task={task} active={unit?.index ?? 0} />}
        </div>
        <div className="cr-under">{task && unit && <Actions task={task} unit={unit} />}</div>
        <Composer model={model} busyPct={running ? running.pct : null} />
      </section>
      {panelOpen && <Panel model={model} />}
    </div>
  );
}
