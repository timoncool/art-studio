import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SetupComponent, SetupStatus } from "../lib/api";
import { setConsent, useConsent } from "../lib/consents";
import { fmtBytes, fmtMemory } from "../lib/format";
import ConfirmDialog from "./ConfirmDialog";

// The question before a download: what is taken, its size, the free space and the video memory.
export default function DownloadConfirm({ ids, status, onConfirm, onCancel }: {
  ids: string[];
  status: SetupStatus;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const { given, loading } = useConsent("download");
  const [dontAsk, setDontAsk] = useState(false);
  const comps = ids.map((id) => status.components.find((c) => c.id === id)).filter((c): c is SetupComponent => !!c);
  const size = comps.reduce((n, c) => n + Math.max(0, c.size - c.bytesOnDisk), 0);
  const need = comps.reduce((n, c) => n + c.spaceNeeded, 0);
  const vram = Math.max(0, ...comps.map((c) => c.vram ?? 0));
  const fits = status.freeBytes == null || need <= status.freeBytes;
  // a person who stopped being asked goes straight on, unless the disk cannot hold it: that is always said
  const goesOn = given && fits;
  const went = useRef(false);
  useEffect(() => {
    if (!goesOn || went.current) return;
    went.current = true;
    onConfirm();
  }, [goesOn, onConfirm]);
  if (loading || goesOn) return null;
  const message = [
    t("settings.dlSize", { size: fmtBytes(size), need: fmtBytes(need) }),
    status.freeBytes != null ? t(fits ? "settings.dlFree" : "settings.dlNoSpace", { free: fmtBytes(status.freeBytes) }) : "",
    vram ? t("settings.dlVram", { vram: fmtMemory(vram) }) : "",
  ].filter(Boolean).join(" ");
  const extra = (
    <label className="inline-flex items-center gap-2 text-[13px] cursor-pointer">
      <input type="checkbox" className="h-4 w-4 accent-[var(--color-accent)]" checked={dontAsk} onChange={(e) => setDontAsk(e.target.checked)} />
      {t("consent.dontAsk")}
    </label>
  );
  return <ConfirmDialog title={t("settings.dlTitle", { name: comps.map((c) => c.name).join(", ") })} message={message} extra={extra} confirmLabel={t("setup.downloadOne")}
    disabled={!fits} onConfirm={async () => { if (dontAsk) await setConsent("download", true); onConfirm(); }} onCancel={onCancel} />;
}
