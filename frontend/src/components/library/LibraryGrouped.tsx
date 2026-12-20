import { ChevronDown, ChevronUp, Layers2, Ungroup } from "lucide-react";
import { art, type WorkSummary } from "../../lib/art";

type StackControlsProps = {
  blurred?: boolean;
  representative: WorkSummary;
  title: string;
  thumbWidth: number;
  count: string;
  expandLabel: string;
  collapseLabel: string;
  disbandLabel: string;
  tabIndex: number;
  onExpand?: () => void;
  onCollapse: () => void;
  selectionHint?: string;
  onDisband: () => void;
};

export default function LibraryGrouped({
  blurred, representative, title, thumbWidth, count, expandLabel, collapseLabel, disbandLabel, tabIndex,
  onExpand, onCollapse, selectionHint, onDisband,
}: StackControlsProps) {
  const { id, width, height } = representative;
  return (
    <div className="lb-stack-controls" role="group" aria-label={title}>
      {onExpand ? <button type="button" className="lb-tile" tabIndex={tabIndex}
        data-blurred={blurred || undefined} data-stack-representative={id} aria-expanded={false} aria-label={expandLabel} title={expandLabel} onClick={onExpand}>
        <img src={art.thumbUrl(id, thumbWidth)} width={width} height={height} alt="" loading="lazy" />
        <span className="lb-tile-size lb-stack-action"><Layers2 size={14} aria-hidden="true" /><span>{expandLabel}</span><b aria-hidden="true">{count}</b><ChevronDown size={14} aria-hidden="true" /></span>
      </button> : <button type="button" className="lb-stack-action" aria-expanded={true}
        aria-disabled={!!selectionHint} aria-label={collapseLabel} title={selectionHint ?? collapseLabel} aria-description={selectionHint} tabIndex={tabIndex}
        onClick={() => { if (!selectionHint) onCollapse(); }}>
        <ChevronUp size={14} aria-hidden="true" /><span>{collapseLabel}</span><b aria-hidden="true">{count}</b>
      </button>}
      <button type="button" className="lb-unstack" title={disbandLabel} onClick={onDisband}>
        <Ungroup size={15} aria-hidden="true" /><span className="sr-only">{disbandLabel}</span>
      </button>
    </div>
  );
}
