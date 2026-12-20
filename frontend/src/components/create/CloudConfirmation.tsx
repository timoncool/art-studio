import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import ConfirmDialog from "../ConfirmDialog";
import { price, validQuote, type CloudGate, type Quote } from "../../lib/cloudTask";

export default function CloudConfirmation({ quote, approve, cancel }: CloudGate) {
  const { t, i18n } = useTranslation();
  const [quoteState, setQuoteState] = useState<"waiting" | "failed" | "expired" | Quote>("waiting");
  const deadline = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    const start = Date.now();
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const fail = () => {
      if (!controller.signal.aborted) setQuoteState("failed");
    };
    const timeout = setTimeout(() => {
      fail();
      controller.abort();
    }, 30_000);
    void quote(controller.signal).then(value => {
      if (controller.signal.aborted) return;
      if (!validQuote(value)) return fail();
      deadline.current = start + value.expires_in_s * 1000;
      const left = deadline.current - Date.now();
      if (left <= 0) return setQuoteState("expired");
      setQuoteState(value);
      expiry = setTimeout(() => setQuoteState("expired"), left);
    }).catch(fail).finally(() => clearTimeout(timeout));
    return () => {
      clearTimeout(expiry);
      clearTimeout(timeout);
      controller.abort();
    };
  }, [quote]);
  useEffect(() => {
    const blockShortcut = (event: KeyboardEvent) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey || event.repeat)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", blockShortcut, true);
    return () => window.removeEventListener("keydown", blockShortcut, true);
  }, []);

  const q = typeof quoteState === "object" ? quoteState : null;
  const amount = q ? price(q.amount_microusd, i18n.language) : "";
  const sent = q?.sent;
  const data = sent && [
    t("cloudApproval.settings"), sent.prompt && t("cloudApproval.prompt"),
    sent.negative && t("cloudApproval.negative"), sent.source && t("cloudApproval.source"),
    sent.mask && t("cloudApproval.mask"), sent.references > 0 && t("cloudApproval.refs", { n: sent.references }),
  ].filter(Boolean).join(", ");
  const message = typeof quoteState === "string" ? t(`cloudApproval.${quoteState}` as const) :
    t("cloudApproval.summary", { amount, n: quoteState.count, stage: t(`cloudApproval.${quoteState.stage}` as const) });
  return <ConfirmDialog danger disabled={!q || q.can_submit !== true} title={t("cloudApproval.title")} message={message}
    extra={q && <div aria-live="polite" className="max-h-[35dvh] overflow-auto text-sm break-words">
      <p className="font-semibold">{q.provider} · {q.model.replace(`cloud:${q.provider}:`, "")}</p>
      <p className="mt-2">{t("cloudApproval.share", { data })}</p>
      {q.can_submit !== true && <p className="mt-2 text-[var(--color-warn)]" role="status">{t("cloudApproval.previewOnly")}</p>}
    </div>}
    confirmLabel={q?.can_submit === true ? t("cloudApproval.pay", { amount }) : t("cloudApproval.confirm")}
    onCancel={() => cancel(t("cloudApproval.cancelled"))}
    onConfirm={() => {
      if (!q || q.can_submit !== true || Date.now() >= deadline.current) {
        setQuoteState("expired");
        throw new Error(t("cloudApproval.expired"));
      }
      approve({ quote_id: q.quote_id, amount_microusd: q.amount_microusd, seed: q.seed });
    }} />;
}
