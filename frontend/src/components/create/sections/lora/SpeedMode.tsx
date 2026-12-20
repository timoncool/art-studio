import { Download } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../../../lib/art";
import { fmtBytes } from "../../../../lib/format";
import { useCreate } from "../../createStore";
import { useSize } from "../../form/hooks";
import { InstallConfirm } from "../../ModelInstall";
import { startBaseDownload } from "../../startBaseDownload";
import { useModelInstall } from "../../useModelInstall";
import { useGrid } from "../grid/store";
import { installed, profilesFor, restriction } from "./speed";
import { useLora } from "./store";

export default function SpeedMode({ model }: { model: ModelCard }) {
  const { t } = useTranslation();
  const size = useSize(model);
  const mode = useCreate((s) => s.mode);
  const grid = useGrid((s) => s.on);
  const assets = useLora((s) => s.assets);
  const ready = useLora((s) => s.phase === "ready");
  const speed = useLora((s) => s.speed);
  const load = useLora((s) => s.load);
  const install = useModelInstall(() => void load());
  const issue = restriction(model.family, size ?? model.defaults, mode, grid);
  const profiles = profilesFor(model);
  const options = profiles.map((p) => {
    const present = ready && installed(p, assets);
    const view = install.view({ components: [p.component] });
    const part = install.status?.components?.find((c) => c.id === p.component);
    const downloadable = part?.size === p.bytes && view.resolution?.kind === "missing";
    return { p, present, view, downloadable };
  });
  const unavailable = options.some(({ present, downloadable }) => !present && !downloadable);
  return <div>
    <span className="cr-note">{t("lora.speed.title")}</span>
    <div className="cr-quality-presets" role="group" aria-label={t("lora.speed.title")}>
      <button type="button" aria-pressed={!speed} onClick={() => useLora.setState({ speed: null })}>
        {t("lora.speed.normal")}
      </button>
      {options.map(({ p, present, view, downloadable }) => {
        const steps = t("create.stepsN", { count: p.steps });
        const label = present ? steps : downloadable ? `${t("setup.downloadOne")} · ${steps} · ${fmtBytes(view.need.bytes)}` : `${steps} · ${t("lora.speed.unavailable")}`;
        return <button type="button" className="inline-flex items-center justify-center gap-1 disabled:opacity-50" key={p.component} title={view.cause || label} aria-label={label}
          aria-pressed={speed?.profile.component === p.component}
          disabled={!!issue || (!present && (!downloadable || install.downloading))}
          onClick={() => {
            if (present) useLora.setState({ speed: { model: model.id, profile: p } });
            else if (downloadable) startBaseDownload(install, view, model.family);
          }}>
          {!present && downloadable && !view.running && <Download size={13} aria-hidden />} {view.running ? `${view.pct}%` : steps}
        </button>;
      })}
    </div>
    {issue && <p className="cr-note">{t(issue)}</p>}
    {!issue && ready && unavailable && (install.status || install.statusError) &&
      <p className="cr-note">{t("lora.speed.unavailable")} <button type="button" onClick={() => { install.reload(); void load(); }}>{t("lora.fix.retry")}</button></p>}
    {install.error && <p role="alert" className="bad">{install.error}</p>}
    {options.map(({ p, view }) => view.failed && <p key={p.component} role="alert" className="bad">{view.line}</p>)}
    <InstallConfirm install={install} />
  </div>;
}
