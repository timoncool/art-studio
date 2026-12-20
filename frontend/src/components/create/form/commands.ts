import { modelLabel } from "../modelLabel";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../../lib/art";
import { useCommands, type Command } from "../../../lib/commands";
import { useBatch } from "./useBatch";
import { useCreate } from "../createStore";
import { useModelPick } from "../modelPick";
import { useSwitchNotice } from "../modelSwitch";
import { shownOf } from "../taskViews";
import {
  applyPreset, chooseAspect, chooseBudget, chooseQuality, chooseSeedMode, fixSize, followAllDefault, followDefault, makeAllDefault, makeDefault,
  lockShownSeed, resetSettings, resetSize, setField, setLoop, stepCount, swapSides, takeSeed, toggleSizeLock, type SizeReset,
} from "./actions";
import { useSettings, useSize } from "./hooks";
import { useKept } from "./kept";
import { fitting, SAMPLERS, SCHEDULERS } from "./sampling";
import { recentSeeds, SEED_MODES } from "./seed";
import { changedFields, fieldsOf, isTuned, QUALITIES, type FieldId } from "./settings";
import { accepts, budgetsFor, canonicalSizes, nearest, size2k } from "./size";

const SIZE_RESETS: SizeReset[] = ["optimal", "model", "square"];

/**
 * The palette's side of the form: every action of the panel that needs no typed text. A value that is typed (a seed,
 * exact pixels, the number of steps, a name) is reached by the command that opens its place.
 */
export function useFormCommands(
  model: ModelCard | undefined,
  open: { sizes: () => void; presets: () => void; models: () => void },
  closeSettings: (() => void) | undefined,
): void {
  const { t } = useTranslation();
  const modelView = useModelPick((s) => s.view);
  const pinnedModel = useModelPick((s) => s.pinned);
  const models = useCreate((s) => s.models);
  const aspect = useCreate((s) => s.aspect);
  const exactSize = useCreate((s) => s.exactSize);
  const lock = useCreate((s) => s.sizeLock);
  const { count, maxCount } = useBatch();
  const loop = useCreate((s) => s.loop);
  const recentText = useCreate((s) => recentSeeds(s.tasks).map((one) => one.seed).join(","));
  const recent = recentText === "" ? [] : recentText.split(",").map(Number);
  const shown = useCreate((s) => !!shownOf(s).unit?.work);
  const set = useCreate((s) => s.set);
  const settings = useSettings();
  const size = useSize(model);
  const kept = useKept((s) => (model ? s.defaults[model.id] : undefined));
  const ownAspects = useKept((s) => s.aspects);
  const presets = useKept((s) => s.presets);
  const undo = useKept((s) => s.undo);
  const switched = useSwitchNotice((s) => s.notice !== null);
  const group = t("create.settings");
  const changed = model ? changedFields(settings, model, kept) : [];
  const ownSize = !model || (!!size && size.width === model.defaults.width && size.height === model.defaults.height);
  const fieldName = (field: FieldId) => (field === "steps" ? t("create.steps") : field === "guidance" ? t("create.form.guidance") : field === "sampler" ? t("create.form.sampler") : field === "scheduler" ? t("create.form.scheduler") : field.slice(4));
  const fields = model ? fieldsOf(model) : [];
  const aspects = [...new Set(model ? [...canonicalSizes(model).map((one) => one.aspect), ...ownAspects.map((one) => one.ratio)] : [])];
  const named = model?.defaults.sampler != null;
  const fixed = model && exactSize && !accepts(model.size, exactSize) ? nearest(model.size, exactSize) : null;
  const commands: Command[] = [
    ...(closeSettings ? [{ id: "create.settings.close", label: t("create.closeSettings"), group, run: closeSettings }] : []),
    ...models.map((card) => ({ id: `create.model.${card.id}`, label: t("create.form.command.model", { name: modelLabel(card, models) }), group, run: () => set({ modelId: card.id }), disabled: card.id === model?.id })),
    { id: "create.model.open", label: t("create.chooseModel"), group, run: () => { set({ panelOpen: true }); open.models(); } },
    { id: "create.model.view.grid", label: t("create.pick.command.viewGrid"), group, run: () => { set({ panelOpen: true }); useModelPick.getState().setView("grid"); open.models(); }, disabled: modelView === "grid" },
    { id: "create.model.view.list", label: t("create.pick.command.viewList"), group, run: () => { set({ panelOpen: true }); useModelPick.getState().setView("list"); open.models(); }, disabled: modelView === "list" },
    ...models.map((card) => ({
      id: `create.model.examples.${card.id}`, label: t("create.pick.command.examples", { name: modelLabel(card, models) }), group,
      run: () => { set({ panelOpen: true }); useModelPick.getState().setView("grid"); useModelPick.getState().pin(card.id); open.models(); },
    })),
    { id: "create.model.examples.hide", label: t("create.pick.hideExamples"), group, run: () => useModelPick.getState().pin(null), disabled: pinnedModel === null },
    { id: "create.count.more", label: t("create.oneMore"), group, run: () => stepCount(1, maxCount), disabled: count >= maxCount },
    { id: "create.count.fewer", label: t("create.fewer"), group, run: () => stepCount(-1, maxCount), disabled: count <= 1 },
    { id: "create.size.open", label: t("create.chooseSize"), group, run: () => { set({ panelOpen: true }); open.sizes(); }, disabled: !model },
    ...aspects.map((ratio) => ({ id: `create.aspect.${ratio}`, label: t("create.form.command.aspect", { name: ratio }), group, run: () => chooseAspect(ratio) })),
    ...ownAspects.map((one) => ({ id: `create.aspect.remove.${one.ratio}`, label: t("create.form.ownRemove", { name: one.name }), group, run: () => { set({ panelOpen: true }); useKept.getState().removeAspect(one.ratio); } })),
    ...(model ? budgetsFor(model) : []).map((value) => ({ id: `create.budget.${value}`, label: t("create.form.command.budget", { value }), group, run: () => chooseBudget(value) })),
    { id: "create.budget.own", label: t("create.form.budgetModel"), group, run: () => chooseBudget(null), disabled: !model },
    { id: "create.budget.2k", label: t("create.form.command.native2k"), group, run: () => chooseBudget("2k"), disabled: !model || !size2k(model.size, aspect) },
    { id: "create.size.lock", label: t(lock ? "create.form.unlockAspect" : "create.form.lockAspect"), group, run: toggleSizeLock },
    { id: "create.size.swap", label: t("create.form.swap"), group, run: swapSides },
    ...(fixed ? [{ id: "create.size.fix", label: t("create.form.sizeFix", { width: fixed.width, height: fixed.height }), group, run: fixSize }] : []),
    ...SIZE_RESETS.map((to) => ({ id: `create.size.${to}`, label: t(`create.form.sizeReset.${to}`), group, run: () => resetSize(to), disabled: to === "model" && !model })),
    ...QUALITIES.map((quality) => ({ id: `create.quality.${quality}`, label: t("create.form.command.quality", { name: t(`create.form.quality.${quality}`) }), group, run: () => chooseQuality(quality), disabled: !model })),
    ...(model && named ? fitting(SAMPLERS, model.prediction, [model.defaults.sampler, settings.sampler]) : []).map((name) => ({ id: `create.sampler.${name}`, label: t("create.form.command.sampler", { name }), group, run: () => setField("sampler", name) })),
    ...(model && named ? fitting(SCHEDULERS, model.prediction, [model.defaults.scheduler, settings.scheduler]) : []).map((name) => ({ id: `create.scheduler.${name}`, label: t("create.form.command.scheduler", { name }), group, run: () => setField("scheduler", name) })),
    ...fields.flatMap((field) => [
      { id: `create.field.reset.${field}`, label: t("create.form.command.resetField", { name: fieldName(field) }), group, run: () => setField(field, undefined), disabled: !changed.includes(field) },
      { id: `create.field.keep.${field}`, label: t("create.form.command.makeDefault", { name: fieldName(field) }), group, run: () => { set({ panelOpen: true }); makeDefault(field); }, disabled: !changed.includes(field) },
      { id: `create.field.follow.${field}`, label: t("create.form.command.followDefault", { name: fieldName(field) }), group, run: () => followDefault(field), disabled: !kept || !(field in kept) },
    ]),
    { id: "create.settings.reset", label: t("create.form.resetAll"), group, run: () => { set({ panelOpen: true }); resetSettings(); }, disabled: !model || (changed.length === 0 && ownSize) },
    { id: "create.settings.keep", label: t("create.form.makeAllDefault"), group, run: () => { set({ panelOpen: true }); makeAllDefault(); }, disabled: changed.length === 0 },
    { id: "create.settings.follow", label: t("create.form.followAllDefault"), group, run: followAllDefault, disabled: !isTuned(kept) },
    ...SEED_MODES.map((mode) => ({ id: `create.seed.${mode}`, label: t("create.form.command.seed", { name: t(`create.form.seedMode.${mode}`) }), group, run: () => chooseSeedMode(mode) })),
    ...recent.map((seed) => ({ id: `create.seed.use.${seed}`, label: t("create.form.seedUse", { seed }), group, run: () => takeSeed(seed) })),
    { id: "create.seed.otherSize", label: t("create.form.seedOtherSize"), group, run: () => { if (lockShownSeed()) { set({ panelOpen: true }); open.sizes(); } }, disabled: !shown },
    { id: "create.loop", label: t(loop ? "create.form.command.loopOff" : "create.form.command.loopOn"), group, run: () => setLoop(!loop) },
    { id: "create.presets", label: t("create.form.presets"), group, run: () => { set({ panelOpen: true }); open.presets(); } },
    ...presets.map((preset) => ({ id: `create.preset.${preset.id}`, label: t("create.form.presetApply", { name: preset.name }), group, run: () => { applyPreset(preset); } })),
    ...presets.map((preset) => ({ id: `create.preset.delete.${preset.id}`, label: t("create.form.presetDelete", { name: preset.name }), group, run: () => { set({ panelOpen: true }); useKept.getState().deletePreset(preset.id); } })),
    { id: "create.form.undo", label: t("create.form.undo"), group, run: () => useKept.getState().takeBack(), disabled: !undo },
    { id: "create.switch.undo", label: t("create.switch.undo"), group, run: () => useSwitchNotice.getState().undo(), disabled: !switched },
  ];
  // Hidden local controls must not reappear as shortcuts for a paid cloud request.
  const localOnly = /^create\.(?:size|aspect|budget|quality|sampler|scheduler|seed|loop)(?:\.|$)/;
  useCommands("create-form", model?.place === "cloud" ? commands.filter(c => !localOnly.test(c.id)) : commands);
}
