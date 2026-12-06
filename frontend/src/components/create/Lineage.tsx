import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { GitBranch, Link2, Repeat2, Shuffle, ZoomIn } from "lucide-react";
import { art } from "../../lib/art";
import { useCreate } from "./createStore";
import { stepsOf } from "./feedLogic";
import { useFeed } from "./feedStore";
import { useMenu } from "./useMenu";

const KNOWN = ["create", "refine", "fill", "edit", "upscale", "extend"] as const;
const isKnown = (operation: string): operation is (typeof KNOWN)[number] => KNOWN.some((one) => one === operation);

function Step({ work, operation, current }: { work: string; operation: string; current: boolean }) {
  const { t } = useTranslation();
  const { open, setOpen, box, trigger } = useMenu();
  const showWork = useFeed((s) => s.showWork);
  const repeatStep = useFeed((s) => s.repeatStep);
  const branchFrom = useFeed((s) => s.branchFrom);
  const similar = useFeed((s) => s.similar);
  const name = isKnown(operation) ? t(`create.chain.${operation}`) : operation;
  const run = (action: () => unknown) => () => { setOpen(false); void action(); };
  return (
    <div className="cr-more cr-step" ref={box}>
      <button type="button" ref={trigger} className={`cr-v cr-vstep${current ? " on" : ""}`} aria-haspopup="menu" aria-expanded={open} aria-current={current} title={t("create.feed.stepMenu")} onClick={() => setOpen(!open)}>
        <img src={art.thumbUrl(work, 48)} alt="" />{name}
      </button>
      {open && (
        <div className="cr-menu left" role="menu">
          <button type="button" role="menuitem" onClick={run(() => showWork(work))}><ZoomIn size={15} />{t("create.feed.step.show")}</button>
          <button type="button" role="menuitem" onClick={run(() => repeatStep(work))}><Repeat2 size={15} />{t("create.feed.step.repeat")}</button>
          <button type="button" role="menuitem" onClick={run(() => branchFrom(work))}><GitBranch size={15} />{t("create.feed.step.branch")}</button>
          <button type="button" role="menuitem" onClick={run(() => similar(work))}><Shuffle size={15} />{t("create.feed.step.similar")}</button>
        </div>
      )}
    </div>
  );
}

/** How the picture on screen came to be, from its source to itself; every step can be made again, branched from or made similar. */
export default function Lineage({ work }: { work: string }) {
  const { t } = useTranslation();
  const lineage = useCreate((s) => s.lineage);
  const ensureLineage = useFeed((s) => s.ensureLineage);
  const gone = useFeed((s) => s.gone);
  const { steps, missing } = stepsOf(work, lineage);
  const removed = missing !== null && gone.includes(missing);
  useEffect(() => { if (missing && !removed) void ensureLineage(work); }, [missing, removed, work, ensureLineage]);
  if (!missing && steps.length <= 1) return null;
  return (
    <div className="cr-steps" role="group" aria-label={t("create.feed.lineage")}>
      {missing && (
        <span className="cr-steps-item">
          {removed
            ? <span className="cr-v gone" title={t("create.feed.sourceRemoved")}><Link2 size={14} />{t("create.feed.sourceRemoved")}</span>
            : <button type="button" className="cr-v" title={t("create.feed.sourceUnread")} aria-label={t("create.feed.sourceUnread")} onClick={() => void ensureLineage(work)}><Link2 size={14} />…</button>}
          {steps.length > 0 && <span className="cr-muted" aria-hidden="true">›</span>}
        </span>
      )}
      {steps.map((step, at) => (
        <span key={step.work} className="cr-steps-item">
          {at > 0 && <span className="cr-muted" aria-hidden="true">›</span>}
          <Step work={step.work} operation={step.operation} current={at === steps.length - 1} />
        </span>
      ))}
    </div>
  );
}
