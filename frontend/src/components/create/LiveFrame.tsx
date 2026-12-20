import { unpackFrame } from "./unpackFrame";
import { useEffect, useRef } from "react";
import { BASE, WINDOW_ID } from "../../lib/api";

// The stage and its thumbnail share one request and one RGB -> RGBA conversion.
// Keep the previous canvas visible until a complete newer frame is available.
type Stream = {
  targets: Set<(image: ImageData) => void>;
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
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return false;
  ctx.putImageData(image, 0, 0);
  return true;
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
        for (const render of stream.targets) render(stream.image);
      } catch {
        // A frame may have expired or the unit may already have ended.
        if (stream.requested === n) return;
      }
      stream.last = n;
    }
  } finally { stream.loading = false; }
}

export type PreviewPainted = (job: string, slot: number) => void;

export default function LiveFrame({ jobId, frame, className, batchIndex, onPainted, frozen = false }: {
  onPainted?: PreviewPainted; frozen?: boolean;
  jobId: string; frame: number; className?: string; batchIndex?: number;
}) {
  const key = batchIndex === undefined ? jobId : JSON.stringify([jobId, batchIndex]);
  const target = useRef<HTMLCanvasElement>(null);
  const alternate = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = target.current;
    if (!canvas || frozen) return;
    const stream: Stream = streams.get(key) ?? {
      targets: new Set(), controller: new AbortController(), last: 0, requested: 0, loading: false,
    };
    streams.set(key, stream);
    const second = alternate.current;
    let front: HTMLCanvasElement | null = null;
    let transition: Animation | undefined;
    const render = (image: ImageData) => {
      // Paint once into the back buffer. The compositor blends the new layer
      // over an opaque previous frame; no RGB copy or timer on the hot path.
      const next = second && front === canvas ? second : canvas;
      if (!draw(next, image)) return;
      if (!front && second) {
        next.parentElement?.setAttribute("data-painted", "true");
        onPainted?.(jobId, batchIndex ?? 0);
      }
      if (second) {
        transition?.cancel();
        if (front) front.style.zIndex = "0";
        next.style.zIndex = "1";
        if (front && next.animate && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
          transition = next.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
          // A newer frame or unmount can cancel the transition before it finishes.
          void transition.finished.catch(() => {});
        }
      }
      front = next;
    };
    stream.targets.add(render);
    if (stream.image) render(stream.image);
    return () => {
      transition?.cancel();
      stream.targets.delete(render);
      if (!stream.targets.size) {
        stream.controller.abort();
        streams.delete(key);
      }
    };
  }, [key, jobId, batchIndex, onPainted, frozen]);
  useEffect(() => {
    if (frozen) return;
    const stream = streams.get(key);
    if (!stream) return;
    stream.requested = Math.max(stream.requested, frame);
    void pump(jobId, stream);
  }, [jobId, frame, key, frozen]);
  if (className === "cr-frame") return (
    <span className={className} data-frame={frame} aria-hidden="true">
      <canvas ref={target} />
      <canvas ref={alternate} />
    </span>
  );
  return <canvas ref={target} className={className} data-frame={frame} aria-hidden="true" />;
}
