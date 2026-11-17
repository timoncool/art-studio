import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../lib/art";
import { useCommands } from "../../lib/commands";
import { fmtBytes } from "../../lib/format";
import { ASSETS_CHANGED, useChanged } from "../../lib/mcpBridge";
import { cardLacks, familyOf, leastGb, wantedOf } from "../models/familiesLogic";
import { useFamilies } from "../models/familiesStore";
import { CatalogueState, FitBadge } from "../models/FamilyBits";
import { useCreate } from "./createStore";
import { InstallBar } from "./ModelInstall";
import type { ModelInstall } from "./useModelInstall";

// "everything" is what the bridge sends after a reconnect; the other names it routes here (queue, styles, wildcards) do not touch the files.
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
  const lacking = !!wanted && wanted.missing.length > 0;
  const lacks = model ? cardLacks(model) : null;
  const group = t("palette.groups.create");
  useCommands("create-parts", [
    {
      id: "parts-install-missing", label: t("create.parts.command"), group, disabled: !family || !lacking,
      run: () => { if (family) useFamilies.getState().askFamily(family.id, undefined, true); },
    },
  ]);
  const gb = family ? leastGb(family.memory_min_bytes) : null;
  const fit = wanted?.variant?.fit ?? family?.pick?.fit ?? null;
  const view = model ? install.view(model) : null;
  return (
    <>
      {local && !family && <CatalogueState />}
      {model && family && fit && (
        <small className="fm-fit-line">
          <FitBadge fit={fit} title={family.pick?.text} />
          {gb !== null && <span>{t("models.families.memory", { gb })}</span>}
        </small>
      )}
      {lacks !== null && <small className="fm-fit-line"><span className="bad">{t("models.families.lacks", { names: lacks })}</span></small>}
      {lacks === null && model && wanted && lacking && <small className="fm-fit-line"><span>{t("models.families.filesOf", { done: wanted.done, count: wanted.total })}</span></small>}
      {view && (view.running || view.paused || view.failed) && (
        <small className="fm-fit-line" title={view.cause}>
          {view.running && <InstallBar pct={view.pct} />}
          <span className={view.failed ? "bad" : undefined}>{view.line}</span>
          {view.running && <span className="mono">{fmtBytes(view.need.bytes)}</span>}
        </small>
      )}
    </>
  );
}
