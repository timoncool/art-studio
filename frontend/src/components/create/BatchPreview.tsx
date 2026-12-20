import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { art } from "../../lib/art";
import LiveFrame, { type PreviewPainted } from "./LiveFrame";

// A progress event carries the last frame number of a step, not a separate event per picture.
// Coalesce steps during a slow read without aborting the only in-flight frame list.
export default function BatchPreview({ jobId, frame, size, onSelect, finalIndex, onPainted }: {
  finalIndex?: number; onPainted?: PreviewPainted;
  jobId: string; frame: number; size: number; onSelect: (index: number) => void;
}) {
  const { t } = useTranslation();
  const [frames, setFrames] = useState<number[]>(() => Array(size).fill(0));
  const [focused, setSelected] = useState<number | null>(null);
  const selected = finalIndex ?? focused;
  const frozen = finalIndex !== undefined;
  const request = useRef<(frame: number) => void>(() => {});
  useEffect(() => {
    if (frozen) return;
    const controller = new AbortController();
    let reading = false;
    let newest = 0;
    request.current = async number => {
      newest = number;
      if (reading) return;
      reading = true;
      let current;
      do {
        current = newest;
        try {
          const list = await art.previewFrames(jobId, controller.signal);
          if (controller.signal.aborted) return;
          setFrames(previous => {
            const next = previous.slice();
            for (const { number, batch_index: slot } of list.frames) {
              if (slot !== undefined && Number.isInteger(slot) && slot >= 0 && slot < size &&
                Number.isSafeInteger(number) && number > next[slot]) next[slot] = number;
            }
            return next;
          });
        } catch { /* Retain the last complete canvas when a preview expires. */ }
      } while (newest > current && !controller.signal.aborted);
      reading = false;
    };
    return () => controller.abort();
  }, [jobId, size, frozen]);
  useEffect(() => { if (!frozen) request.current(frame); }, [frame, jobId, size, frozen]);
  const columns = Math.ceil(Math.sqrt(size));
  return <div className="cr-batch-live"
    style={{ gridTemplateColumns: selected === null ? `repeat(${columns},minmax(0,1fr))` : "1fr",
      gridTemplateRows: selected === null ? `repeat(${Math.ceil(size / columns)},minmax(0,1fr))` : "1fr" }}
    onKeyDown={event => {
      if (event.key === "Escape" && selected !== null) {
        event.preventDefault();
        event.stopPropagation();
        setSelected(null);
      }
    }}>
    {frames.map((number, index) => {
      const label = selected === index ? t("batching.show") : t("batching.open", { index: index + 1 });
      return <button key={index} type="button" aria-label={label} title={label}
        hidden={selected !== null && selected !== index} aria-pressed={selected === index} disabled={frozen || !number}
        onClick={() => {
          if (selected === index) setSelected(null);
          else { setSelected(index); onSelect(index); }
        }}>
        {number > 0 && <LiveFrame className="cr-frame" jobId={jobId} frame={number} batchIndex={index} onPainted={onPainted} frozen={frozen} />}
      </button>;
    })}
  </div>;
}
