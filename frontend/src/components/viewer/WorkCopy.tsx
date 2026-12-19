import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import { copyWorkImage } from "../../lib/workCopy";

export default function WorkCopy({ id }: { id: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state !== "copied") return;
    const timer = window.setTimeout(() => setState("idle"), 1500);
    return () => window.clearTimeout(timer);
  }, [state]);
  const label = t("viewer.copyImage");
  return (
    <>
      <button type="button" className="lx-btn" title={label} aria-label={label} onClick={() => {
        void copyWorkImage(id).then(() => setState("copied"), (error: unknown) => {
          console.warn("[lightbox] copy picture:", error);
          setState("failed");
        });
      }}>
        {state === "copied" ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
      </button>
      <span className={state === "failed" ? "lx-note bad" : "lx-sr"} role={state === "failed" ? "alert" : "status"}>
        {state === "copied" ? t("agent.copied") : state === "failed" ? t("create.feed.copyFailed") : ""}
      </span>
    </>
  );
}
