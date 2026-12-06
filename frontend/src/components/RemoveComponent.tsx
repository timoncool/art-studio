import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "lucide-react";
import { api, SetupError, type SetupComponent, type SetupStatus } from "../lib/api";
import { fmtBytes } from "../lib/format";
import ConfirmDialog from "./ConfirmDialog";
import { useDownloadErrorText } from "../lib/setupText";

// Removes a downloaded component (and a partial leftover) after confirming how much space it frees.
export default function RemoveComponent({ c, disabled, onDone, onError }: {
  c: SetupComponent;
  disabled?: boolean;
  onDone: (status: SetupStatus, freed: number) => void;
  onError: (msg: string) => void;
}) {
  const { t } = useTranslation();
  const errText = useDownloadErrorText();
  const [open, setOpen] = useState(false);
  if (c.delivery !== "download" || c.bytesOnDisk <= 0) return null;
  // A removal error stays in the confirm dialog (ConfirmDialog shows it itself); per-file partial failures go to the caller and the dialog closes.
  const confirm = async () => {
    try {
      const r = await api.setupRemove([c.id]);
      onDone(r.status, r.freedBytes);
      if (r.errors.length > 0) onError(`${t("downloads.removeErrors")} · ${r.errors.join("; ")}`);
      setOpen(false);
    } catch (e) {
      throw new Error(e instanceof SetupError ? `${errText(e.code)} · ${e.detail}` : String(e), { cause: e });
    }
  };
  return (
    <>
      <button onClick={() => setOpen(true)} disabled={disabled} title={t("downloads.remove")} aria-label={t("downloads.remove")}
        className="shrink-0 inline-flex items-center justify-center min-h-6 min-w-6 px-1.5 py-1 rounded-md border border-[var(--color-border)] text-[var(--color-muted)] hover:border-[var(--color-danger,#ef4444)] hover:text-[var(--color-danger,#ef4444)] disabled:opacity-40">
        <Trash2 size={12} />
      </button>
      {open && (
        <ConfirmDialog danger
          title={t("downloads.removeTitle", { name: c.name })}
          message={t("downloads.removeConfirm", { size: fmtBytes(c.bytesOnDisk) })}
          confirmLabel={t("downloads.remove")}
          onConfirm={confirm} onCancel={() => setOpen(false)} />
      )}
    </>
  );
}
