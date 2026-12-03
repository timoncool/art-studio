import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { setConsent, useConsent } from "../../lib/consents";
import type { ModelTerms } from "../../lib/families";
import { fmtBytes } from "../../lib/format";
import ConfirmDialog from "../ConfirmDialog";
import { DownloadModelTerms } from "../models/DownloadModelTerms";

/** The question before a first-run download that starts outside the first run's own screens: what is taken, its size and the free space. */
export default function FirstRunAsk({ name, sizeText, need, free, modelTerms, onConfirm, onCancel }: {
  name: string;
  sizeText: string;
  need: number;
  free: number | null;
  modelTerms?: ModelTerms;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const { given, loading } = useConsent("download");
  const [dontAsk, setDontAsk] = useState(false);
  const fits = free == null || need <= free;
  const goesOn = !modelTerms && given && fits;
  const went = useRef(false);
  useEffect(() => {
    if (!goesOn || went.current) return;
    went.current = true;
    onConfirm();
  }, [goesOn, onConfirm]);
  if (goesOn || (loading && !modelTerms)) return null;
  const message = [
    sizeText,
    free == null ? "" : fits ? t("firstRun.free", { free: fmtBytes(free) }) : t("downloads.noSpace", { need: fmtBytes(need), free: fmtBytes(free) }),
  ].filter(Boolean).join(" ");
  const extra = modelTerms ? <DownloadModelTerms models={[modelTerms]} /> : (
    <label className="inline-flex items-center gap-2 text-[13px] cursor-pointer">
      <input type="checkbox" className="h-4 w-4 accent-[var(--color-accent)]" checked={dontAsk} onChange={(e) => setDontAsk(e.target.checked)} />
      {t("consent.dontAsk")}
    </label>
  );
  return <ConfirmDialog title={t("settings.dlTitle", { name })} message={message} extra={extra} confirmLabel={t("setup.downloadOne")}
    disabled={!fits} onConfirm={async () => {
      if (!modelTerms && dontAsk) await setConsent("download", true);
      onConfirm();
    }} onCancel={onCancel} />;
}
