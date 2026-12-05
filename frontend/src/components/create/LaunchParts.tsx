import { useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Dices, ImageUp, ListRestart, Shuffle, SlidersHorizontal, Sparkles } from "lucide-react";
import { art, type ModelCard } from "../../lib/art";
import { keyLabel, useKeymap, withKey } from "../../lib/keyStore";
import { useCreate } from "./createStore";
import { useKept } from "./form/kept";
import { settingsPart } from "./form/settings";
import { connectLaunchInputs, fillMaskRequirement, heldStrength, isModelInput, keptStrength, nearestRefineStrength, REFINE, refineMax, refineStrengthPositions, typedStrength, VARIATIONS, wordsStops } from "./launch";
import { fourVariants, openVariations, pickStartFile, refineHiRes, refineShown, repeatExactly, repeatSettings } from "./launchActions";
import { contributed, openSection, useSections } from "./sections";
import { shownOf } from "./taskViews";

connectLaunchInputs({
  read: (model) => contributed({ model: model.id }, model),
  openReferences: () => openSection("references"),
});

/** The strength of a refinement: a slider and a number field. The field keeps what is typed as a draft, so "40" can be typed through "4". */
export function StrengthField() {
  const { t, i18n } = useTranslation();
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const kept = useKept((s) => model && s.defaults[model.id]);
  const steps = useCreate((s) => model?.defaults ? settingsPart(s, model, kept).steps ?? model.defaults.steps : undefined);
  const max = refineMax(model);
  const strength = useCreate((s) => s.strength);
  const shown = heldStrength(strength, model);
  const set = useCreate((s) => s.set);
  const [draft, setDraft] = useState<string | null>(null);
  const compact = Number(shown.toFixed(2));
  const number = compact.toLocaleString(i18n.resolvedLanguage);
  const fractional = draft === null && !Number.isInteger(compact);
  const label = t("create.launch.strength");
  const positions = steps === undefined ? [] : refineStrengthPositions(steps, max);
  const slide = (value: number | undefined) => {
    if (value === undefined) return;
    setDraft(null);
    set({ strength: value });
  };
  const slideWithKey = (event: KeyboardEvent<HTMLInputElement>) => {
    // A reopened recipe and its slider position can differ as doubles but encode the same f32 strength.
    const current = Math.fround(shown / 100);
    let value: number | undefined;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowUp":
        value = positions.find((position) => Math.fround(position / 100) > current) ?? positions.at(-1);
        break;
      case "ArrowLeft":
      case "ArrowDown":
        value = positions.findLast((position) => Math.fround(position / 100) < current) ?? positions[0];
        break;
      case "Home":
        value = positions[0];
        break;
      case "End":
        value = positions.at(-1);
        break;
      default:
        return;
    }
    event.preventDefault();
    slide(value);
  };
  const typed = (text: string) => {
    setDraft(text);
    const value = typedStrength(text, max);
    if (value !== null) set({ strength: value });
  };
  const settle = () => {
    if (draft === null) return;
    const value = Number(draft);
    if (draft.trim() !== "" && Number.isFinite(value)) set({ strength: keptStrength(value, max) });
    setDraft(null);
  };
  return (
    <div className="cr-strength">
      <span>{label}</span>
      <input
        type="range" min={REFINE.min} max={max} step="any" value={shown} disabled={positions.length === 0}
        aria-label={label} aria-valuetext={number}
        onChange={(event) => slide(nearestRefineStrength(positions, event.currentTarget.valueAsNumber))}
        onKeyDown={slideWithKey}
      />
      <span className="cr-strength-number">
        {fractional && <span className="cr-strength-value mono" aria-hidden="true">{number}</span>}
        <input
          className="cr-input mono" type="number" inputMode="numeric" min={REFINE.min} max={max} step={fractional ? "any" : 1}
          value={draft ?? String(compact)} aria-label={label} lang={i18n.resolvedLanguage}
          onChange={(event) => typed(event.target.value)} onBlur={settle}
          // Enter also launches from the window's listener, which runs after this one: the strength is settled first
          onKeyDown={(event) => { if (event.key === "Enter") settle(); }}
        />
        <span className="cr-muted" aria-hidden="true">%</span>
      </span>
    </div>
  );
}

/** The context row of the composer while a variation or a refinement is being set up. */
export function LaunchModeRow({ leave }: { leave: ReactNode }) {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const variation = useCreate((s) => s.variation);
  const start = useCreate((s) => s.start);
  const shown = useCreate((s) => { const { unit } = shownOf(s); return unit?.status === "done" ? unit.work : null; });
  const set = useCreate((s) => s.set);
  if (mode === "vary") {
    return (
      <div className="cr-cx">
        <b>{t("create.launch.vary")}</b>
        <span className="cr-seg">
          {VARIATIONS.map((kind) => (
            <button key={kind} type="button" className={variation === kind ? "on" : ""} aria-pressed={variation === kind} onClick={() => set({ variation: kind })}>
              {t(`create.launch.variation.${kind}`)}
            </button>
          ))}
        </span>
        <span className="cr-grow" />
        {leave}
      </div>
    );
  }
  if (mode !== "refine") return null;
  const picture = start ? art.inputUrl(start.input) : shown ? art.thumbUrl(shown, 96) : null;
  return (
    <div className="cr-cx cr-cx-refine">
      <b>{t("create.launch.refine")}</b>
      {picture && <img className="cr-start" src={picture} alt={t("create.launch.startPicture")} />}
      <button type="button" className="cr-chip cr-small" onClick={pickStartFile}><ImageUp size={14} />{t("create.launch.otherPicture")}</button>
      <StrengthField />
      {leave}
    </div>
  );
}

/** The launches a finished picture offers, as items of its menu. */
export function LaunchMenuItems({ work, onPick }: { work: string; onPick: () => void }) {
  const { t } = useTranslation();
  useKeymap();
  const item = (Icon: typeof Copy, label: string, run: () => void, action?: string) => (
    <button type="button" role="menuitem" aria-keyshortcuts={action ? keyLabel(action) : undefined} title={action ? withKey(label, action) : undefined} onClick={() => { onPick(); run(); }}><Icon size={15} />{label}</button>
  );
  return (
    <>
      {item(Shuffle, t("create.launch.vary"), () => openVariations(), "create-vary")}
      {item(SlidersHorizontal, t("create.launch.refine"), refineShown)}
      {item(Sparkles, t("upscale.mode.detail"), () => void refineHiRes(work))}
      {item(Dices, t("create.launch.fourVariants"), () => void fourVariants(work))}
      {item(Copy, t("create.launch.repeatExactly"), () => void repeatExactly(work))}
      {item(ListRestart, t("create.launch.repeatSettings"), () => void repeatSettings(work))}
    </>
  );
}

/** "Repeat exactly" and "Repeat the settings" beside the facts of a work in the viewer. */
export function LaunchWorkActions({ work, onPick }: { work: string; onPick: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <button type="button" className="cr-act" onClick={() => { onPick(); void repeatExactly(work); }}><Copy size={15} />{t("create.launch.repeatExactly")}</button>
      <button type="button" className="cr-act" onClick={() => { onPick(); void repeatSettings(work); }}><ListRestart size={15} />{t("create.launch.repeatSettings")}</button>
    </>
  );
}

/** What the model asks for before a launch, under its name: a model that cannot make a picture from words alone needs one to start from. */
export function ModelNeeds({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  useSections((s) => s.revision);
  const lines = wordsStops({ model, prompt: "", plan: { state: "idle" }, sections: [] })
    .filter((problem) => isModelInput(problem) && problem.id !== "needs-mask")
    .map(({ id, words }) => id === "needs-picture" ? t("create.launch.needsPicture") : t(words.key, words.values ?? {}));
  const mask = fillMaskRequirement(model);
  if (mask) lines.push(`${t("queue.operation.fill")}: ${t(mask.key, mask.values ?? {})}`);
  return lines.length > 0 ? <small>{lines.join(" · ")}</small> : null;
}
