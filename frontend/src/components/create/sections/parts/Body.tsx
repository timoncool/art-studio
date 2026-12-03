import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { api, SELECTION_CHANGED, slot, type Selection } from "../../../../lib/api";
import { art, type MissingModelPart, type ModelCard } from "../../../../lib/art";
import { fmtBytes } from "../../../../lib/format";
import type { FamilyView, PartFile } from "../../../../lib/families";
import { absent, engineBytes, engineNeed, familyOf, fitOf, leastGb, slotChoices, sumBytes, wantedOf } from "../../../models/familiesLogic";
import { useFamilies } from "../../../models/familiesStore";
import { CatalogueState, PartsList } from "../../../models/FamilyBits";
import StatusLine from "../../../models/StatusLine";
import { useCreate } from "../../createStore";
import { unavailableKey } from "../../modelDownload";

function partChoicesOf(family: FamilyView) {
  return slotChoices(family).map((choice) => ({
    ...choice,
    taken: choice.taken?.presence === "unrecognised" ? null : choice.taken,
    others: choice.others.filter((file) => file.presence !== "unrecognised"),
  })).filter((choice) => choice.others.length > 0);
}

const isPickable = (file: PartFile): file is PartFile & { selection_id: string } =>
  !!file.selection_id && /^part:[a-f0-9]{64}$/.test(file.selection_id)
  && (file.presence === "installed" || file.presence === "outdated");

type SlotChange = "pending" | "failed" | { value: string; previousDiagnostics: ModelCard["model_parts"] };

let modelRead = 0;
async function refreshModelCards() {
  if (!useCreate.getState().loaded) return;
  const request = ++modelRead;
  const models = await art.models();
  if (request === modelRead) useCreate.setState({ models });
}

function MissingParts({ parts }: { parts: NonNullable<ModelCard["model_parts"]> }) {
  const { t } = useTranslation();
  const id = useId();
  const required = parts.missing.filter((part) => part.requirement !== "optional");
  const optional = parts.missing.filter((part) => part.requirement === "optional");
  const rows = (items: MissingModelPart[], heading: "diagnosisRequired" | "diagnosisOptional") => items.length > 0 && (
    <section className="fm-section" aria-labelledby={`${id}-${heading}`}>
      <h4 className="cr-note" id={`${id}-${heading}`}>{t(`create.parts.${heading}`)}</h4>
      {items.some((part) => part.requirement === "one_of") && <p className="cr-note">{t("create.parts.diagnosisOneOf")}</p>}
      <ul className="fm-parts">
        {items.map((part) => (
          <li key={part.slot} className="absent">{t(`create.parts.diagnosisReason.${part.reason}`, { name: part.label })}</li>
        ))}
      </ul>
    </section>
  );
  return (
    <>
      <p className="cr-note">{t("create.parts.diagnosisQuant", { quant: parts.quant })}</p>
      {rows(required, "diagnosisRequired")}
      {rows(optional, "diagnosisOptional")}
    </>
  );
}

function PartPickers({ family, catalogue, diagnostics }: {
  family: FamilyView;
  catalogue?: { files: PartFile[]; engine: number };
  diagnostics?: ModelCard["model_parts"];
}) {
  const { t } = useTranslation();
  const id = useId();
  const [selection, setSelection] = useState<Selection>();
  const [readFailed, setReadFailed] = useState(false);
  const [changes, setChanges] = useState<Record<string, SlotChange | undefined>>({});
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    let request = 0;
    const read = () => {
      const current = ++request;
      void api.engineSettings().then(({ selection }) => {
        if (current !== request) return;
        setSelection(selection);
        setReadFailed(false);
      }, () => {
        if (current === request) setReadFailed(true);
      });
    };
    read();
    window.addEventListener(SELECTION_CHANGED, read);
    return () => {
      mounted.current = false;
      request++;
      window.removeEventListener(SELECTION_CHANGED, read);
    };
  }, []);

  const save = async (key: string, value: string) => {
    setChanges((before) => ({ ...before, [key]: "pending" }));
    try {
      const saved = await api.setSelection(key, value);
      if (mounted.current) {
        // A POST reply updates only its own slot. A newer GET reconciles the full selection.
        setSelection((before) => ({ ...before, [key]: slot(saved, key) }));
        setChanges((before) => ({ ...before, [key]: { value, previousDiagnostics: diagnostics } }));
      }
      void refreshModelCards().catch(() => undefined);
    } catch {
      if (mounted.current) setChanges((before) => ({ ...before, [key]: "failed" }));
    }
  };

  const slots = family.slots.map((part) => {
    const key = `part.${family.id}.${part.slot}`;
    const value = slot(selection, key) ?? "auto";
    const explicit = value !== "auto";
    const change = changes[key];
    const savedSinceDiagnosis = typeof change === "object" && change.value === value && change.previousDiagnostics === diagnostics;
    const savedMissing = !savedSinceDiagnosis && diagnostics?.missing.some((one) => one.slot === part.slot && one.reason === "saved_choice_unavailable");
    const choices = part.choices.filter(isPickable).filter((file) => !savedMissing || file.selection_id !== value);
    const picked = explicit ? choices.find((file) => file.selection_id === value) : undefined;
    return { part, key, choices, value, explicit, picked, status: typeof change === "string" ? change : undefined };
  });
  const manual = slots.filter((one) => one.explicit);
  const isManual = (slotId: string | null) => manual.some(({ part }) => part.slot === slotId);
  const shown = catalogue ? catalogue.files.filter((file) => !isManual(file.slot)).concat(manual.flatMap(({ picked }) => picked ? [picked] : [])) : [];
  const missing = absent(shown);
  const skipPinned = catalogue?.files.some((file) => file.presence === "missing" && isManual(file.slot));
  const legacy = catalogue ? partChoicesOf(family).filter((choice) => !slots.some(({ part, choices, explicit }) =>
    part.slot === choice.slot && (choices.length > 0 || explicit))) : [];

  return (
    <>
      {catalogue && <PartsList files={shown} />}
      {catalogue && family.blocking.filter((part) => !isManual(part.slot)).map((part) => (
        <p key={part.slot} className="cr-note bad">{t("create.parts.problem", { text: part.text })}</p>
      ))}
      {legacy.map((choice) => (
        <p key={choice.slot} className="cr-note">{choice.taken
          ? t("models.families.choices", { slot: choice.label, taken: choice.taken.name, others: choice.others.map((file) => file.name).join(", ") })
          : t("models.families.choicesNone", { slot: choice.label, others: choice.others.map((file) => file.name).join(", ") })}</p>
      ))}
      {readFailed && <p className="cr-note bad" role="alert">{t("create.parts.choiceReadFailed")}</p>}
      {!selection && !readFailed && slots.some(({ choices }) => choices.length > 0) && (
        <p className="cr-note" role="status">{t("create.parts.loading")}</p>
      )}
      {selection && slots.filter(({ choices, explicit }) => choices.length > 0 || explicit).map(({ part, key, choices, value, explicit, picked, status }) => {
        const unavailable = explicit && !picked;
        const fieldId = `${id}-${part.slot}`;
        const description = unavailable || status ? `${fieldId}-status` : undefined;
        return (
          <div key={key}>
            <label className="fm-fit-line" htmlFor={fieldId}>
              <span className="cr-muted">{part.label}</span>
              <select id={fieldId} className="cr-input min-w-0" value={value} aria-describedby={description} disabled={status === "pending"}
                onChange={(event) => { void save(key, event.target.value); }}>
                <option value="auto">{t("create.parts.auto")}</option>
                {unavailable && <option value={value} disabled>{t("create.parts.choiceMissingOption")}</option>}
                {choices.map((file) => <option key={file.selection_id} value={file.selection_id}>{file.name}</option>)}
              </select>
            </label>
            {description && (
              <div id={description} aria-live="polite">
                {unavailable && <p className="cr-note bad">{t("create.parts.choiceMissing")}</p>}
                {status === "pending" && <p className="cr-note">{t("create.parts.choiceSaving")}</p>}
                {status === "failed" && <p className="cr-note bad">{t("create.parts.choiceFailed")}</p>}
              </div>
            )}
          </div>
        );
      })}
      {catalogue && missing.length > 0 && (
        <button type="button" className="cr-chip" onClick={() => useFamilies.getState().askFamily(family.id, skipPinned ? missing.map((file) => file.id) : undefined, true)}>
          <Download size={14} />{t("models.families.getAll", { size: fmtBytes(sumBytes(missing) + (skipPinned ? 0 : catalogue.engine)) })}
        </button>
      )}
    </>
  );
}

export default function Body({ model }: { model: ModelCard | undefined }) {
  const { t } = useTranslation();
  const overview = useFamilies((s) => s.overview);
  const phase = useFamilies((s) => s.phase);
  const family = familyOf(overview, model?.family);
  const engine = useFamilies((s) => (family ? engineBytes(engineNeed(family, s.cards, s.components)) : 0));
  if (!model) return <p className="cr-note">{t("create.noModel")}</p>;
  if (model.place !== "local") return null;
  const diagnostics = model.model_parts;
  const code = model.unavailable?.code;
  const engineReason = code?.startsWith("engine_") ? unavailableKey(code) : null;
  if (!family && !diagnostics && !engineReason) {
    return phase === "ready" ? <p className="cr-note">{t("create.parts.unlisted", { name: model.name })}</p> : <CatalogueState />;
  }
  const wanted = family && !diagnostics ? wantedOf(family, null) : null;
  const variant = diagnostics ? family?.variants.find((one) => one.quant === diagnostics.quant) : wanted?.variant;
  const gb = family ? leastGb(family.memory_min_bytes) : null;
  return (
    <div className="fm-fit">
      <CatalogueState />
      {family && (variant || wanted || gb !== null) && (
        <div className="fm-fit-line">
          {(variant || wanted) && <StatusLine view={fitOf(family, variant ?? null)} />}
          {gb !== null && <span className="cr-muted">{t("models.families.memory", { gb })}</span>}
        </div>
      )}
      {engineReason && <p className="cr-note bad">{t(engineReason)}</p>}
      {diagnostics && <MissingParts parts={diagnostics} />}
      {family && <PartPickers key={family.id} family={family} diagnostics={diagnostics} catalogue={wanted ? { files: wanted.files, engine } : undefined} />}
    </div>
  );
}
