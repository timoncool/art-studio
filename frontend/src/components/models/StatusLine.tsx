import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { CircleX, Star, TriangleAlert } from "lucide-react";
import { fmtBytes } from "../../lib/format";
import { statusOf, type StatusLineView, type StatusView } from "./familiesLogic";
import "./models.css";
import "./families.css";

export function StatusIcon({ tone }: { tone: "warn" | "bad" }) {
  const Icon = tone === "warn" ? TriangleAlert : CircleX;
  return <Icon size={14} aria-hidden="true" className={`tone-${tone}`} />;
}

export function StatusReason({ exception }: { exception: StatusLineView["exception"] }) {
  const { t } = useTranslation();
  if (!exception) return null;
  const { full } = exception;
  return <p className="md-quiet fm-reason">{"text" in full ? full.text : t(full.key)}</p>;
}

export default function StatusLine({ view, showReason = true }: { view: StatusView; showReason?: boolean }) {
  const { t } = useTranslation();
  const { exception, parts } = statusOf(view);
  if (!exception && parts.length === 0) return null;
  return (
    <div className="fm-status">
      <div className="fm-status-line md-status-text">
        {exception && <><StatusIcon tone={exception.tone} />{t(exception.short)}</>}
        {parts.map((part, index) => (
          <Fragment key={part.kind === "label" ? part.key : part.kind}>
            {(exception || index > 0) && " · "}
            {part.kind === "quant" && part.value}
            {part.kind === "size" && fmtBytes(part.bytes)}
            {part.kind === "files" && t("models.families.filesShort", { done: part.done, count: part.total })}
            {part.kind === "label" && <>{part.starred && <Star size={14} aria-hidden="true" className="fm-star" />}{t(part.key)}</>}
          </Fragment>
        ))}
      </div>
      {showReason && <StatusReason exception={exception} />}
    </div>
  );
}
