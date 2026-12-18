import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeftRight, ChevronDown, RotateCcw, Lock, LockOpen, Plus, X } from "lucide-react";
import type { ModelCard, Size } from "../../../lib/art";
import Hint from "../../Hint";
import { useCreate } from "../createStore";
import { chooseAspect, chooseFamilySize, fixSize, resetSize, swapSides, toggleSizeLock } from "./actions";
import AspectTrack from "./AspectTrack";
import { SizePicker } from "./QuickSettings";
import { useKept } from "./kept";
import { accepts, canonicalSizes, familySizePresets, MAX_OWN_ASPECTS, nearest, reduced, reproportioned, sideRange, sizeNow, typedSide, type OwnAspectProblem } from "./size";

const ASPECT_NAMES = { "1:1": "square", "4:3": "classic", "3:4": "classicTall", "3:2": "photo", "2:3": "photoTall", "16:9": "wide", "9:16": "tall" } as const;
const PROBLEM_KEYS = { name: "create.form.ownNoName", ratio: "create.form.ownBadRatio", limit: "create.form.ownLimit", taken: "create.form.ownTaken" } as const satisfies Record<OwnAspectProblem, string>;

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
  const { min, max, step } = sideRange(model.size);
  const side = (which: keyof Size, label: string) => (
    <input
      className="cr-input cr-num mono" type="number" inputMode="numeric" min={min} max={max} step={step}
      aria-label={label} title={t("create.form.sideRange", { label, min, max, step })}
      aria-invalid={!accepts(model.size, size)}
      value={draft?.side === which ? draft.text : String(size[which])}
      onChange={(event) => {
        const text = event.target.value;
        if (/^\d{0,5}$/.test(text)) setDraft({ side: which, text });
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape" && draft) {
          event.stopPropagation();
          setDraft(null);
        }
      }}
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
        <SizePicker model={model} />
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
      <div className="cr-own">
        <input className="cr-input" value={name} maxLength={40} placeholder={t("create.form.ownName")} aria-label={t("create.form.ownName")} onChange={(event) => setName(event.target.value)} />
        <input className="cr-input cr-num mono" value={ratio} maxLength={11} placeholder="21:9" aria-label={t("create.form.ownRatio")} title={t("create.form.ownRatio")} onChange={(event) => setRatio(event.target.value.replace(/[^\d:.]/g, ""))} onKeyDown={(event) => { if (event.key === "Enter") add(); }} />
        <button type="button" className="cr-icon cr-icon-s" disabled={full} title={full ? t("create.form.ownLimit", { max: MAX_OWN_ASPECTS }) : t("create.form.ownAdd")} aria-label={t("create.form.ownAdd")} onClick={add}><Plus size={15} /></button>
      </div>
      {problem && <div className="cr-note warn" role="status">{t(PROBLEM_KEYS[problem], { max: MAX_OWN_ASPECTS })}</div>}
    </div>
  );
}

export default function SizeMenu({ model, open = true, toggle }: { model: ModelCard; open?: boolean; toggle?: () => void }) {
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
      <button key={id} type="button" className={className} title={name} aria-pressed={ratio === aspect}
        aria-labelledby={labelId} aria-describedby={showPreview ? previewId : undefined}
        onMouseEnter={() => setHovered(id)} onMouseLeave={() => setHovered(null)}
        onFocus={(event) => setKeyboardPreview(event.currentTarget.matches(":focus-visible") ? id : null)}
        onBlur={() => setKeyboardPreview(null)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") setKeyboardPreview(id);
        }}
        onClick={() => { commitDraft(); chooseAspect(ratio); }}>
        <span className="cr-shape" aria-hidden="true" style={{ width: 20 * width / Math.max(width,height), height: 20 * height / Math.max(width,height) }} />
        <span className="cr-ratio-label">
          <span id={labelId} className="flex min-w-0 items-baseline gap-2"><b className="mono">{ratio}</b>{" "}<small className={id.startsWith("own-") ? "" : "sr-only"}>{name}</small></span>
          <span id={previewId} aria-hidden={!showPreview} className={showPreview ? "mono text-xs" : "mono text-xs hidden invisible"}>{pixels.format(width)} × {pixels.format(height)}</span>
        </span>
      </button>
    );
  };
  const presets = familySizePresets(model);
  return (
    <>
      <div className="cr-aspect-track">
        <button type="button" className="cr-ratio-toggle mono" aria-label={t("create.chooseSize")} aria-expanded={open} onClick={toggle}>
          {aspect}<ChevronDown size={13} />
        </button>
        <AspectTrack model={model} />
        <button type="button" className="cr-icon cr-icon-s" title={t("create.form.sizeReset.model")} aria-label={t("create.form.sizeReset.model")} onClick={() => resetSize("model")}><RotateCcw size={15} /></button>
      </div>
      <ExactSize model={model} size={size} lock={lock} draft={draft} setDraft={setDraft} commit={commitDraft} />
      {open && <div className="cr-size-menu">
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
      <details>
        <summary>{t("create.form.ownAspect", { n: own.length, max: MAX_OWN_ASPECTS })}</summary>
        <OwnAspects />
      </details>
      </div>}
    </>
  );
}
