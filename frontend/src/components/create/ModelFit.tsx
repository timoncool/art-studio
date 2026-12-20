import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../lib/art";
import { useCommands } from "../../lib/commands";
import { fmtBytes } from "../../lib/format";
import { ASSETS_CHANGED, useChanged } from "../../lib/mcpBridge";
import { cardLacks, familyOf, requiredCount } from "../models/familiesLogic";
import { useFamilies } from "../models/familiesStore";
import { CatalogueState } from "../models/FamilyBits";
import { StatusIcon } from "../models/StatusLine";
import { useCreate } from "./createStore";
import FitSummary from "./FitSummary";
import { openSection } from "./sections";
import { InstallBar } from "./ModelInstall";
import type { ModelInstall } from "./useModelInstall";

// "everything" is what the bridge sends after a reconnect; a kind the bridge does not know also lands here and does not touch the files.
const RELOADS = ["assets", "families", "everything"];

export default function ModelFit({ model, install }: { model: ModelCard | undefined; install: ModelInstall }) {
  const { t } = useTranslation();
  const overview = useFamilies((s) => s.overview);
  const phase = useFamilies((s) => s.phase);
  useEffect(() => { if (phase === "idle") void useFamilies.getState().load(); }, [phase]);
  useChanged(ASSETS_CHANGED, (notice) => {
    if (RELOADS.includes(notice.changed)) {
      void useFamilies.getState().load();
      void useCreate.getState().load();
    }
  });
  const local = model?.place === "local";
  const family = local ? familyOf(overview, model?.family) : null;
  const diagnostics = model?.model_parts;
  // /families lists every bundled download, including tools for other
  // operations. /models knows which files the effective quant actually needs.
  const wanted = family && (!diagnostics || family.pick?.quant === diagnostics.quant) ? requiredCount(family) : null;
  const lacking = diagnostics
    ? diagnostics.missing.some((part) => part.requirement !== "optional" || part.reason === "saved_choice_unavailable")
    : !!wanted && wanted.total > 0 && !wanted.complete;
  const lacks = model ? cardLacks(model) : null;
  const group = t("palette.groups.create");
  useCommands("create-parts", [
    {
      id: "parts-install-missing", label: t("create.parts.command"), group, disabled: !family || !lacking,
      run: () => { if (diagnostics) openSection("parts"); else if (family) useFamilies.getState().askFamily(family.id, undefined, true); },
    },
  ]);
  const view = model ? install.view(model) : null;
  return (
    <>
      {local && !family && <CatalogueState />}
      {local && model && <FitSummary model={model} />}
      {lacks !== null && <small className="fm-fit-line"><span className="md-status-text"><StatusIcon tone="bad" />{t("models.families.lacks", { names: lacks })}</span></small>}
      {model && wanted && !wanted.complete && wanted.total > 0 && lacking && <small className="fm-fit-line"><span>{t("models.families.filesOf", { done: wanted.done, count: wanted.total })}</span></small>}
      {view && (view.running || view.paused || view.failed) && (
        <div>
          <small className="fm-fit-line">
            {view.running && <InstallBar pct={view.pct} />}
            <span className="md-status-text">{view.failed && <StatusIcon tone="bad" />}{view.line}</span>
            {view.running && <span className="mono">{fmtBytes(view.need.bytes)}</span>}
          </small>
          {view.cause && <p className="md-quiet fm-reason">{view.cause}</p>}
        </div>
      )}
    </>
  );
}
