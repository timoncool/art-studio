import { unpackFrame } from "./unpackFrame";
import { useEffect, useRef } from "react";
import { BASE, WINDOW_ID } from "../../lib/api";

// The stage and its thumbnail share one request and one RGB -> RGBA conversion.
// Keep the previous canvas visible until a complete newer frame is available.
type Stream = {
  targets: Set<HTMLCanvasElement>;
  controller: AbortController;
  last: number;
  requested: number;
  loading: boolean;
  image?: ImageData;
};
const streams = new Map<string, Stream>();

function draw(canvas: HTMLCanvasElement, image: ImageData) {
  if (canvas.width !== image.width) canvas.width = image.width;
  if (canvas.height !== image.height) canvas.height = image.height;
  canvas.getContext("2d", { alpha: false })?.putImageData(image, 0, 0);
}

async function pump(job: string, stream: Stream) {
  if (stream.loading) return;
  stream.loading = true;
  try {
    while (stream.requested > stream.last && !stream.controller.signal.aborted) {
      const n = stream.requested;
      try {
        const response = await fetch(BASE + "/jobs/" + encodeURIComponent(job) + "/preview?raw=" + n,
          { signal: stream.controller.signal, headers: { "x-art-window": WINDOW_ID } });
        if (!response.ok) throw new Error("preview_expired");
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (stream.controller.signal.aborted) return;
        stream.image = unpackFrame(response.headers.get("content-type") ?? "", bytes, stream.image);
        for (const canvas of stream.targets) draw(canvas, stream.image);
      } catch {
        // A frame may have expired or the unit may already have ended.
        if (stream.requested === n) return;
      }
      stream.last = n;
    }
  } finally { stream.loading = false; }
}

export default function LiveFrame({ jobId, frame, className }: { jobId: string; frame: number; className?: string }) {
  const target = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = target.current;
    if (!canvas) return;
    const stream: Stream = streams.get(jobId) ?? {
      targets: new Set(), controller: new AbortController(), last: 0, requested: 0, loading: false,
    };
    streams.set(jobId, stream);
    stream.targets.add(canvas);
    if (stream.image) draw(canvas, stream.image);
    return () => {
      stream.targets.delete(canvas);
      if (!stream.targets.size) {
        stream.controller.abort();
        streams.delete(jobId);
      }
    };
  }, [jobId]);
  useEffect(() => {
    const stream = streams.get(jobId);
    if (!stream) return;
    stream.requested = Math.max(stream.requested, frame);
    void pump(jobId, stream);
  }, [jobId, frame]);
  return <canvas ref={target} className={className} data-frame={frame} aria-hidden="true" />;
}
