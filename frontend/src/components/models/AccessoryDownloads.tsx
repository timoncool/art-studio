import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { familiesApi, type AccessoryDownload } from "../../lib/families";
import { notify } from "../../lib/notices";
import { fmtBytes } from "../../lib/format";
import { ASSETS_CHANGED } from "../../lib/mcpBridge";
import { useSetupStatus } from "../../lib/useSetupStatus";
import { FamilyQuestion } from "./FamilyBits";
import { consentOfFamily, familyOf, type Consent } from "./familiesLogic";

function changed() {
  window.dispatchEvent(new CustomEvent(ASSETS_CHANGED, { detail: { changed: "families" } }));
}

type Props = {
  offers: AccessoryDownload[];
  owner: string;
  target: "references" | "assistant";
  disabled?: boolean;
};

export default function AccessoryDownloads(props: Props) {
  if (!props.offers.length) return null;
  // A changed encoder/model, revision of an offer, or installation of the file
  // invalidates the previous confirmation, including a pending catalogue lookup.
  return <Offers key={JSON.stringify([props.owner, props.offers])} {...props} />;
}

function Offers({ offers, target, disabled }: Props) {
  const { t } = useTranslation();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState<Consent>();
  const { status, downloading, reload } = useSetupStatus();
  const active = status?.active;
  const own = active && offers.some((offer) => active.ids.includes(offer.only[0])) ? active : null;
  const notified = useRef<string | null>(null);
  useEffect(() => {
    if (!own || own.status !== "completed" || notified.current === own.id) return;
    notified.current = own.id;
    changed();
  }, [own]);
  const ask = async (offer: AccessoryDownload) => {
    if (checking || downloading || disabled) return;
    setError(undefined);
    setChecking(true);
    try {
      const overview = await familiesApi.overview();
      const family = familyOf(overview, offer.family);
      const file = family?.optional_files?.find((part) => part.id === offer.only[0]);
      if (!family || !file || file.presence !== "missing" || file.bytes !== offer.bytes || file.name !== offer.name) {
        setError(t("create.parts.accessoryChanged"));
        changed();
        return;
      }
      setAsking(consentOfFamily(overview, family, null, [file.id]));
    } catch {
      setError(t("models.error.offline"));
    } finally {
      setChecking(false);
    }
  };
  return <div className="flex min-w-0 flex-col items-start gap-1 text-xs">
    <span className="text-[var(--color-muted)]">{t(target === "assistant" ? "create.parts.assistantVision" : "create.parts.forReferences")}</span>
    {offers.map((offer) => <button key={offer.only[0]} type="button"
      disabled={disabled || checking || !!asking || downloading}
      onClick={() => void ask(offer)}
      className="inline-flex items-center gap-1 max-w-full px-2 py-1.5 rounded-md border border-[var(--color-border)] text-left hover:border-[var(--color-accent)] disabled:opacity-50">
      <Download aria-hidden size={14} className="shrink-0" />
      <span className="min-w-0 break-words">{t("create.parts.downloadPart", { name: offer.name, size: fmtBytes(offer.bytes) })}</span>
    </button>)}
    {error && <p role="alert">{error}</p>}
    {own?.status === "failed" && <p role="alert">{own.error || t("models.error.noReason")}</p>}
    {downloading && own && <p role="status">{t("downloads.phaseDownload")} {own.total > 0 && Math.round(100 * own.downloaded / own.total) + "%"}</p>}
    {asking && createPortal(<FamilyQuestion consent={asking} busy={!!disabled || downloading}
      onCancel={() => setAsking(undefined)}
      onConfirm={async () => {
        const answer = await familiesApi.install(asking.ask);
        setAsking(undefined);
        if ("download" in answer) notify(t("models.families.started", { name: asking.name }), "success");
        else changed();
        reload();
      }} />, document.body)}
  </div>;
}
