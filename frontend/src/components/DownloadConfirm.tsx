import { useTranslation } from "react-i18next";
import type { SetupComponent, SetupStatus } from "../lib/api";
import { fmtBytes } from "../lib/format";
import ConfirmDialog from "./ConfirmDialog";

// The question before a download: what is taken, its size, the free space and the video memory.
export default function DownloadConfirm({ ids, status, onConfirm, onCancel }: {
  ids: string[];
  status: SetupStatus;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const comps = ids.map((id) => status.components.find((c) => c.id === id)).filter((c): c is SetupComponent => !!c);
  const size = comps.reduce((n, c) => n + Math.max(0, c.size - c.bytesOnDisk), 0);
  const need = comps.reduce((n, c) => n + c.spaceNeeded, 0);
  const vram = Math.max(0, ...comps.map((c) => c.vram ?? 0));
  const fits = status.freeBytes == null || need <= status.freeBytes;
  const message = [
    t("settings.dlSize", { size: fmtBytes(size), need: fmtBytes(need) }),
    status.freeBytes != null ? t(fits ? "settings.dlFree" : "settings.dlNoSpace", { free: fmtBytes(status.freeBytes) }) : "",
    vram ? t("settings.dlVram", { vram: fmtBytes(vram) }) : "",
  ].filter(Boolean).join(" ");
  return <ConfirmDialog title={t("settings.dlTitle", { name: comps.map((c) => c.name).join(", ") })} message={message} confirmLabel={t("setup.downloadOne")}
    disabled={!fits} onConfirm={onConfirm} onCancel={onCancel} />;
}
