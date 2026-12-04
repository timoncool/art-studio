import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeftRight, Check, Lock, LockOpen, Plus, X } from "lucide-react";
import type { ModelCard, Size } from "../../../lib/art";
import Hint from "../../Hint";
import { useCreate } from "../createStore";
import { chooseAspect, chooseBudget, chooseFamilySize, fixSize, resetSize, swapSides, toggleSizeLock, type SizeReset } from "./actions";
import { useSize } from "./hooks";
import { useKept } from "./kept";
import { accepts, budgetsFor, canonicalSizes, familySizePresets, MAX_OWN_ASPECTS, megapixels, nearest, reduced, reproportioned, size2k, sizeNow, typedSide, type OwnAspectProblem } from "./size";

const ASPECT_NAMES = { "1:1": "square", "4:3": "classic", "3:4": "classicTall", "3:2": "photo", "2:3": "photoTall", "16:9": "wide", "9:16": "tall" } as const;
const RESETS: SizeReset[] = ["optimal", "model", "square"];
const PROBLEM_KEYS = { name: "create.form.ownNoName", ratio: "create.form.ownBadRatio", limit: "create.form.ownLimit", taken: "create.form.ownTaken" } as const satisfies Record<OwnAspectProblem, string>;

/** Under the size: megapixels, the exact pixels, the mark of the model's own size and the time the plan gives. */
export function SizeLine({ model }: { model: ModelCard }) {
  const { t } = useTranslation();
  const size = useSize(model);
  const plan = useCreate((s) => s.plan);
  if (!size) return null;
  const own = size.width === model.defaults.width && size.height === model.defaults.height;
  const seconds = plan.state === "ok" && !plan.otherStart ? plan.seconds : null;
  return (
    <div className="cr-size-line mono">
      <span className="cr-frame-room" aria-hidden="true"><span className="cr-frame" style={{ aspectRatio: `${size.width} / ${size.height}` }} /></span>
      <span>{t("create.mp", { value: megapixels(size) })}</span>
      <span>{size.width} × {size.height}</span>
      {own && <span className="cr-good"><Check size={12} />{t("create.form.recommendedSize")}</span>}
      {seconds != null && <span>{seconds < 90 ? t("create.form.seconds", { value: Math.max(1, Math.round(seconds)) }) : t("create.form.minutes", { value: Math.round(seconds / 60) })}</span>}
    </div>
  );
}

type SideDraft = { side: keyof Size; text: string } | null;

function ExactSize({ model, size, lock, draft, setDraft, commit }: {
  model: ModelCard;
  size: Size;
  lock: boolean;
  draft: SideDraft;
  setDraft: (draft: SideDraft) => void;
  commit: () => void;
}) {
  const { t } = useTranslation();
  const side = (which: keyof Size, label: string) => (
    <input
      className="cr-input cr-num mono" inputMode="numeric" aria-label={label} title={label}
      value={draft?.side === which ? draft.text : String(size[which])}
      onChange={(event) => setDraft({ side: which, text: event.target.value.replace(/\D/g, "").slice(0, 5) })}
      onBlur={commit}
      onKeyDown={(event) => { if (event.key === "Enter") commit(); }}
    />
  );
  const fixed = accepts(model.size, size) ? null : nearest(model.size, size);
  const lockLabel = t(lock ? "create.form.unlockAspect" : "create.form.lockAspect");
  return (
    <>
      <div className="cr-exact">
        {side("width", t("create.form.width"))}
        <span className="cr-muted">×</span>
        {side("height", t("create.form.height"))}
        <button type="button" className="cr-icon cr-icon-s" title={lockLabel} aria-label={lockLabel} aria-pressed={lock} onClick={toggleSizeLock}>{lock ? <Lock size={15} /> : <LockOpen size={15} />}</button>
        <button type="button" className="cr-icon cr-icon-s" title={t("create.form.swap")} aria-label={t("create.form.swap")} onClick={swapSides}><ArrowLeftRight size={15} /></button>
      </div>
      {fixed && (
        <div className="cr-note warn" role="status">
          <span>{t("create.form.sizeRefused", { width: size.width, height: size.height, multiple: Math.max(1, model.size.multiple) })}</span>
          <button type="button" className="cr-chip cr-small" onClick={fixSize}>{t("create.form.sizeFix", { width: fixed.width, height: fixed.height })}</button>
        </div>
      )}
    </>
  );
}

function OwnAspects() {
  const { t } = useTranslation();
  const aspects = useKept((s) => s.aspects);
  const addAspect = useKept((s) => s.addAspect);
  const [name, setName] = useState("");
  const [ratio, setRatio] = useState("");
  const [problem, setProblem] = useState<OwnAspectProblem | null>(null);
  const full = aspects.length >= MAX_OWN_ASPECTS;
  const add = () => {
    const failed = addAspect(name, ratio);
    setProblem(failed);
    if (failed) return;
    chooseAspect(ratio.split(":").map((part) => String(Number(part.trim()))).join(":"));
    setName("");
    setRatio("");
  };
  return (
    <div>
      <div className="cr-label">{t("create.form.ownAspect", { n: aspects.length, max: MAX_OWN_ASPECTS })} <Hint text={t("create.form.hint.ownAspect", { max: MAX_OWN_ASPECTS })} /></div>
      <div className="cr-own">
        <input className="cr-input" value={name} maxLength={40} placeholder={t("create.form.ownName")} aria-label={t("create.form.ownName")} onChange={(event) => setName(event.target.value)} />
        <input className="cr-input cr-num mono" value={ratio} maxLength={11} placeholder="21:9" aria-label={t("create.form.ownRatio")} title={t("create.form.ownRatio")} onChange={(event) => setRatio(event.target.value.replace(/[^\d:.]/g, ""))} onKeyDown={(event) => { if (event.key === "Enter") add(); }} />
        <button type="button" className="cr-icon cr-icon-s" disabled={full} title={full ? t("create.form.ownLimit", { max: MAX_OWN_ASPECTS }) : t("create.form.ownAdd")} aria-label={t("create.form.ownAdd")} onClick={add}><Plus size={15} /></button>
      </div>
      {problem && <div className="cr-note warn" role="status">{t(PROBLEM_KEYS[problem], { max: MAX_OWN_ASPECTS })}</div>}
    </div>
  );
}

/** The size menu: the model's own sizes first, the person's proportions, megapixels with 2K, exact pixels, the ways back. */
export default function SizeMenu({ model }: { model: ModelCard }) {
  const { t, i18n } = useTranslation();
  const aspect = useCreate((s) => s.aspect);
  const budget = useCreate((s) => s.budget);
  const exactSize = useCreate((s) => s.exactSize);
  const lock = useCreate((s) => s.sizeLock);
  const setForm = useCreate((s) => s.setForm);
  const own = useKept((s) => s.aspects);
  const removeAspect = useKept((s) => s.removeAspect);
  const menuId = useId();
  const [draft, setDraft] = useState<SideDraft>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [keyboardPreview, setKeyboardPreview] = useState<string | null>(null);
  const activePreview = keyboardPreview ?? hovered;
  const size = sizeNow(model, { aspect, budget, exactSize });
  const value = Number(draft?.text);
  const editedSize = draft && Number.isInteger(value) && value > 0 && value !== size[draft.side]
    ? typedSide(model.size, size, draft.side, value, lock)
    : null;
  const commitDraft = () => {
    if (!draft) return;
    setDraft(null);
    if (editedSize) setForm(lock ? { exactSize: editedSize } : { exactSize: editedSize, aspect: reduced(editedSize) });
  };
  const pixels = new Intl.NumberFormat(i18n.language, { useGrouping: false });
  const aspectButton = (id: string, ratio: string, name: string, className: string) => {
    const choice = reproportioned(model, { aspect, budget, exactSize: editedSize ?? exactSize }, ratio);
    const { width, height } = sizeNow(model, choice);
    const labelId = `${menuId}-${id}-label`;
    const previewId = `${menuId}-${id}-preview`;
    const showPreview = activePreview === id;
    return (
      <button key={id} type="button" className={className} aria-pressed={ratio === aspect}
        aria-labelledby={labelId} aria-describedby={showPreview ? previewId : undefined}
        onMouseEnter={() => setHovered(id)} onMouseLeave={() => setHovered(null)}
        onFocus={(event) => setKeyboardPreview(event.currentTarget.matches(":focus-visible") ? id : null)}
        onBlur={() => setKeyboardPreview(null)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") setKeyboardPreview(id);
        }}
        onClick={() => { commitDraft(); chooseAspect(ratio); }}>
        <span className="grid w-full min-w-0 grid-cols-1 leading-tight">
          <span id={labelId} className="flex min-w-0 items-baseline gap-2"><b className="mono">{ratio}</b>{" "}<small>{name}</small></span>
          <span id={previewId} aria-hidden={!showPreview} className={showPreview ? "mono text-xs" : "mono text-xs invisible"}>{pixels.format(width)} × {pixels.format(height)}</span>
        </span>
      </button>
    );
  };
  const native2k = size2k(model.size, aspect);
  const presets = familySizePresets(model);
  return (
    <div className="cr-size-menu">
      {presets.length > 0 && <div>
        <div className="cr-label">{t("create.form.recommendedSize")}</div>
        <div className="cr-aspect-grid">
          {presets.map((one) => {
            const selected = one.size.width === size.width && one.size.height === size.height;
            return (
              <button key={`${one.size.width}-${one.size.height}`} type="button" className={selected ? "on" : ""} aria-pressed={selected}
                onClick={() => chooseFamilySize(one.aspect, one.size)}>
                <b className="mono">{one.aspect}</b><small>{one.size.width} × {one.size.height}</small>
              </button>
            );
          })}
        </div>
      </div>}
      <div>
        <div className="cr-label">{t("create.form.aspects")} <Hint text={t("create.form.hint.aspects")} /></div>
        <div className="cr-aspect-grid" onMouseMove={() => setKeyboardPreview(null)} onPointerDown={() => setKeyboardPreview(null)}>
          {canonicalSizes(model).map((one) => {
            const name = one.aspect in ASPECT_NAMES ? t(`create.form.aspect.${ASPECT_NAMES[one.aspect as keyof typeof ASPECT_NAMES]}`) : t("create.form.aspect.model");
            return aspectButton(one.aspect, one.aspect, name, one.aspect === aspect ? "on" : "");
          })}
          {own.map((one) => {
            const id = `own-${one.ratio}`;
            const removeLabel = t("create.form.ownRemove", { name: one.name });
            return (
              <span key={id} className={`cr-own-aspect${one.ratio === aspect ? " on" : ""}`}>
                {aspectButton(id, one.ratio, one.name, "")}
                <button type="button" className="cr-own-x" title={removeLabel} aria-label={removeLabel} onClick={() => {
                  setHovered((current) => current === id ? null : current);
                  setKeyboardPreview((current) => current === id ? null : current);
                  removeAspect(one.ratio);
                }}><X size={12} /></button>
              </span>
            );
          })}
        </div>
      </div>
      <div>
        <div className="cr-label">{t("create.form.megapixels")} <Hint text={t("create.form.hint.megapixels")} /></div>
        <div className="cr-seg cr-budgets">
          <button type="button" className={budget === null && !exactSize ? "on" : ""} aria-pressed={budget === null && !exactSize} title={t("create.form.budgetModel")} onClick={() => chooseBudget(null)}>{t("create.form.budgetOwn")}</button>
          {budgetsFor(model).map((value) => (
            <button key={value} type="button" className={budget === value && !exactSize ? "on" : ""} aria-pressed={budget === value && !exactSize} onClick={() => chooseBudget(value)}>{value}</button>
          ))}
          <button type="button" className={budget === "2k" && !exactSize ? "on" : ""} aria-pressed={budget === "2k" && !exactSize} disabled={!native2k} title={native2k ? `${native2k.width} × ${native2k.height}` : t("create.form.no2k")} onClick={() => chooseBudget("2k")}>2K</button>
        </div>
        {!native2k && <div className="cr-note">{t("create.form.no2k")}</div>}
      </div>
      <div>
        <div className="cr-label">{t("create.form.exact")} <Hint text={t("create.form.hint.exact", { min: model.size.min_side, max: model.size.max_side })} /></div>
        <ExactSize model={model} size={size} lock={lock} draft={draft} setDraft={setDraft} commit={commitDraft} />
        <div className="cr-note">{t("create.form.sizeMultiple", { multiple: Math.max(1, model.size.multiple), min: model.size.min_side, max: model.size.max_side })}</div>
      </div>
      <div className="cr-resets">
        {RESETS.map((to) => <button key={to} type="button" className="cr-chip cr-small" onClick={() => resetSize(to)}>{t(`create.form.sizeReset.${to}`)}</button>)}
      </div>
      <OwnAspects />
    </div>
  );
}
