import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoaderCircle, Sparkles } from "lucide-react";
import type { Example, KeptExample } from "../../lib/catalog";
import { useStore } from "../../store";
import { useCanvas } from "../canvas/canvasStore";
import { useCreate } from "../create/createStore";
import { modelChoiceLabel } from "../create/modelLabel";
import { useFeedSearch } from "../create/search/feedSearch";
import { currentProjectVersion } from "../projects/current";
import { useProjects } from "../projects/projectStore";
import { useQueue } from "../queue/queueStore";
import { exampleGeneration } from "./exampleGeneration";
import { exampleLoras } from "./modelsLogic";
import { cancelExampleDownload } from "./toCreate";

type Props = {
  example: Example | KeptExample;
  family: string | null;
  checkpoint: string | null;
  close: () => void;
};

export default function ExampleGenerate({ example, family, checkpoint, close }: Props) {
  const { t } = useTranslation();
  const hint = useId();
  const models = useCreate(state => state.models);
  const selected = useCreate(state => state.modelId);
  const cloud = useCreate(state => state.cloudCreate);
  const blocked = useCreate(state => state.submitting || state.preparingCanvas);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const choice = exampleGeneration(example, family, models, selected, checkpoint);
  const card = "recipe" in choice ? models.find(model => model.id === choice.recipe.model) : undefined;
  const reason = "reason" in choice && choice.reason === "prompt" ? "prompt"
    : cloud ? "local" : "reason" in choice ? choice.reason : card?.place !== "local" ? "model" : null;

  async function generate() {
    const state = useCreate.getState();
    if (reason || !("recipe" in choice) || lock.current || state.submitting || state.preparingCanvas ||
        state.models !== models || state.modelId !== selected || state.cloudCreate) return;
    const project = currentProjectVersion();
    const { recipe, size } = choice;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      // The usual queue owns task selection, progress and the hand-off from
      // an already running series. Don't replace the editor on a refusal.
      if (!await state.queue(recipe, size)) {
        setError(useCreate.getState().submitError || t("models.generateExample.failed"));
        return;
      }
    } catch (problem) {
      setError(problem instanceof Error && problem.message || t("models.generateExample.failed"));
      return;
    } finally {
      lock.current = false;
      setPending(false);
    }
    if (project !== currentProjectVersion()) return;
    cancelExampleDownload();
    const create = useCreate.getState();
    create.recallGallery(recipe);
    useCreate.setState({
      start: null, upscaleRestore: null, viewing: null, viewingCompare: false, canvasPinned: false, loop: false,
      seedMode: recipe.seed == null ? "random" : "locked", seed: recipe.seed == null ? "" : String(recipe.seed),
    });
    useCanvas.getState().deactivate();
    useFeedSearch.getState().view(null);
    useProjects.getState().set({ page: false });
    useQueue.getState().setPanel(false);
    close();
    useStore.getState().setSection("create");
  }

  return <div className="lx-section">
    <button type="button" className="md-btn main justify-center min-h-9" aria-describedby={hint}
      aria-busy={pending} disabled={!!reason || pending || blocked} onClick={event => {
        if (event.detail <= 1) void generate();
      }}>
      {pending ? <LoaderCircle className="motion-safe:animate-spin" size={16} aria-hidden /> : <Sparkles size={16} aria-hidden />}
      {t(pending ? "batching.sending" : "models.generateExample.run")}
    </button>
    <p id={hint} className="lx-note wrap-anywhere">
      {reason ? t(`models.generateExample.${reason}`) : blocked && !pending ? t("batching.sending") :
        card && "recipe" in choice && <>
          {t("models.generateExample.target", { model: modelChoiceLabel(card, models), width: choice.size.width, height: choice.size.height })}
          {exampleLoras(example).length > 0 && !choice.recipe.loras?.length && <> · {t("models.generateExample.noLoras")}</>}
          {choice.useDefaults && <span className="block">{t("models.generateExample.profile")}</span>}
        </>}
    </p>
    {error && <p className="lx-note bad wrap-anywhere" role="alert">{error}</p>}
  </div>;
}
