import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../lib/art";
import { useCommands } from "../../lib/commands";
import { fmtBytes } from "../../lib/format";
import { ASSETS_CHANGED, useChanged } from "../../lib/mcpBridge";
import { cardLacks, familyOf, fitOf, leastGb, wantedOf } from "../models/familiesLogic";
import { useFamilies } from "../models/familiesStore";
import { CatalogueState } from "../models/FamilyBits";
import StatusLine, { StatusIcon } from "../models/StatusLine";
import { useCreate } from "./createStore";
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
  const wanted = family ? wantedOf(family, null) : null;
  const diagnostics = model?.model_parts;
  const variant = diagnostics ? family?.variants.find((one) => one.quant === diagnostics.quant) : wanted?.variant;
  const plan = useCreate((state) => state.modelId === model?.id ? state.plan : null);
  const native = model?.engine === "sdcpp" && (plan?.state !== "ok" || plan.nativePlacement);
  const limited = !native && plan?.state === "ok" && (plan.fit !== "fits" || plan.problems.some((problem) => problem.blocks));
  const fit = !native && !limited && family && (variant || (!diagnostics && wanted)) ? fitOf(family, variant ?? null) : null;
  const lacking = !!wanted && wanted.missing.length > 0;
  const lacks = model ? cardLacks(model) : null;
  const group = t("palette.groups.create");
  useCommands("create-parts", [
    {
      id: "parts-install-missing", label: t("create.parts.command"), group, disabled: !family || !lacking,
      run: () => { if (family) useFamilies.getState().askFamily(family.id, undefined, true); },
    },
  ]);
  const gb = family && !native && !limited ? leastGb(family.memory_min_bytes) : null;
  const view = model ? install.view(model) : null;
  return (
    <>
      {local && !family && <CatalogueState />}
      {limited && <div className="fm-fit-line"><span className="md-status-text">
        <StatusIcon tone="warn" />{t(plan.fit === "with_offload" ? "models.fitShort.offload" : "models.fitShort.no")}
      </span></div>}
      {(fit || gb !== null) && (
        <div className="fm-fit-line">
          {fit && <StatusLine view={fit} />}
          {gb !== null && <span>{t("models.families.memory", { gb })}</span>}
        </div>
      )}
      {lacks !== null && <small className="fm-fit-line"><span className="md-status-text"><StatusIcon tone="bad" />{t("models.families.lacks", { names: lacks })}</span></small>}
      {lacks === null && model && wanted && lacking && <small className="fm-fit-line"><span>{t("models.families.filesOf", { done: wanted.done, count: wanted.total })}</span></small>}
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
