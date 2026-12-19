import { art, type WorkSummary } from "../../lib/art";

type StackControlsProps = {
  blurred?: boolean;
  representative: WorkSummary;
  title: string;
  thumbWidth: number;
  expandLabel: string;
  disbandLabel: string;
  tabIndex: number;
  onExpand?: () => void;
  onDisband: () => void;
};

export default function LibraryGrouped({
  blurred, representative, title, thumbWidth, expandLabel, disbandLabel, tabIndex, onExpand, onDisband,
}: StackControlsProps) {
  const { id, width, height } = representative;
  return (
    <div className="grid gap-1" role="group" aria-label={title}>
      {onExpand && <button type="button" className="lb-tile" tabIndex={tabIndex}
        data-blurred={blurred || undefined} data-stack-representative={id} aria-expanded={false} onClick={onExpand}>
        <img src={art.thumbUrl(id, thumbWidth)} width={width} height={height} alt="" loading="lazy" />
        <span className="lb-tile-size">{expandLabel}</span>
      </button>}
      <button type="button" className="cr-chip cr-small justify-self-start" onClick={onDisband}>
        {disbandLabel}
      </button>
    </div>
  );
}
