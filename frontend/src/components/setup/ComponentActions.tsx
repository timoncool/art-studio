import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, FolderDown, RefreshCw } from "lucide-react";
import { api, SetupError, type SetupComponent, type SetupStatus } from "../../lib/api";
import { useDownloadErrorText } from "../../lib/setupText";
import RemoveComponent from "../RemoveComponent";

/** File actions shared by the model catalogue and the hardware pane. The caller
 * owns confirmation and downloading; browsing only adopts local files. */
export default function ComponentActions({ component, busy, compact = false, onDownload, onStatus, onError }: {
  component: SetupComponent; busy: boolean; compact?: boolean;
  onDownload: (id: string) => void;
  onStatus: (value: SetupStatus) => void;
  onError: (message: string) => void;
}) {
  const { t } = useTranslation();
  const errText = useDownloadErrorText();
  const [browsing, setBrowsing] = useState(false);
  if (component.delivery !== "download") return null;
  const disabled = busy || browsing;
  const browse = async () => {
    if (disabled) return;
    setBrowsing(true);
    try {
      const result = await api.setupBrowse(component.id);
      if (result.picked) onStatus(result.status);
      if (result.errors.length > 0) onError(`${t("downloads.importErrors")} · ${result.errors.join("; ")}`);
    } catch (error) {
      onError(error instanceof SetupError ? `${errText(error.code)} · ${error.detail}` : error instanceof Error ? error.message : String(error));
    } finally {
      setBrowsing(false);
    }
  };
  const label = component.installed ? t("settings.redownload") : t("setup.downloadOne");
  const button = "inline-flex items-center justify-center gap-1 min-h-7 min-w-7 px-1.5 rounded-md text-[12px] border border-[var(--color-border)] hover:border-[var(--color-accent)] disabled:opacity-40";
  return (
    <div role="group" aria-label={component.name} className="flex items-center gap-1.5 shrink-0">
      <RemoveComponent c={component} disabled={disabled} onDone={onStatus} onError={onError} />
      <button type="button" onClick={browse} disabled={disabled} title={t("settings.browseFolder")}
        aria-label={t("settings.browseFolder")} className={button}>
        <FolderDown size={14} />
      </button>
      {component.fitsVram === false && !component.installed
        ? <span className="text-[11px] text-[var(--color-warn)]">{t("setup.noVramShort")}</span>
        : <button type="button" onClick={() => onDownload(component.id)} disabled={disabled}
            aria-label={label} title={label} className={`${button} text-[var(--color-accent-2)]`}>
            {component.installed ? <RefreshCw size={14} /> : <Download size={14} />}
            {!compact && label}
          </button>}
    </div>
  );
}
