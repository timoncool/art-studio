import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Dices, ImageUp, ListRestart, Shuffle, SlidersHorizontal } from "lucide-react";
import { art, type ModelCard } from "../../lib/art";
import { useCreate } from "./createStore";
import { REFINE, VARIATIONS } from "./launch";
import { fourVariants, openVariations, pickStartFile, refineShown, repeatExactly, repeatSettings } from "./launchActions";
import { shownOf } from "./taskViews";

/** The context row of the composer while a variation or a refinement is being set up. */
export function LaunchModeRow({ leave }: { leave: ReactNode }) {
  const { t } = useTranslation();
  const mode = useCreate((s) => s.mode);
  const variation = useCreate((s) => s.variation);
  const strength = useCreate((s) => s.strength);
  const start = useCreate((s) => s.start);
  const shown = useCreate((s) => { const { unit } = shownOf(s); return unit?.status === "done" ? unit.work : null; });
  const set = useCreate((s) => s.set);
  const kept = (value: number) => Math.min(REFINE.max, Math.max(REFINE.min, Math.round(value)));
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
    <div className="cr-cx">
      <b>{t("create.launch.refine")}</b>
      {picture && <img className="cr-start" src={picture} alt={t("create.launch.startPicture")} />}
      <button type="button" className="cr-chip cr-small" onClick={pickStartFile}><ImageUp size={14} />{t("create.launch.otherPicture")}</button>
      <label className="cr-strength">
        <span>{t("create.launch.strength")}</span>
        <input type="range" min={REFINE.min} max={REFINE.max} step={REFINE.step} value={strength} onChange={(event) => set({ strength: kept(Number(event.target.value)) })} />
        <input
          className="cr-input mono" type="number" min={REFINE.min} max={REFINE.max} step={1} value={strength} aria-label={t("create.launch.strength")}
          onChange={(event) => { if (event.target.value !== "") set({ strength: kept(Number(event.target.value)) }); }}
        />
        <span className="cr-muted" aria-hidden="true">%</span>
      </label>
      <span className="cr-grow" />
      {leave}
    </div>
  );
}

/** The launches a finished picture offers, as items of its menu. */
export function LaunchMenuItems({ work, onPick }: { work: string; onPick: () => void }) {
  const { t } = useTranslation();
  const canRefine = useCreate((s) => !!s.models.find((card) => card.id === s.modelId)?.caps.refine);
  const item = (Icon: typeof Copy, label: string, run: () => void, disabled = false) => (
    <button type="button" role="menuitem" disabled={disabled} title={disabled ? t("create.modelCant") : undefined} onClick={() => { onPick(); run(); }}><Icon size={15} />{label}</button>
  );
  return (
    <>
      {item(Shuffle, t("create.launch.vary"), () => openVariations())}
      {item(SlidersHorizontal, t("create.launch.refine"), refineShown, !canRefine)}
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
  if (!model || model.unavailable || model.caps.create) return null;
  return <small>{t("create.launch.needsPicture")}</small>;
}
