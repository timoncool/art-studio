import { useEffect, useRef, useState } from "react";
import { ImageOff } from "lucide-react";
import type { Media } from "../../lib/catalog";

/** A picture or a video of a site, straight from the site's address; what fails to load, or is absent, is the placeholder with `label`.
 * A video plays muted while `active`. `full` asks for the picture itself instead of the smaller copy. */
export default function Cover({ media, blur, label, active = false, full = false }: { media: Media | null; blur: number; label: string; active?: boolean; full?: boolean }) {
  const [failed, setFailed] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (active) element.play().catch((problem: unknown) => console.warn("[models] a video cover did not play:", problem));
    else element.pause();
  }, [active]);
  if (!media || failed) {
    return <span className="md-ph" aria-hidden="true">{media && <ImageOff size={22} strokeWidth={1.5} />}<span>{label}</span></span>;
  }
  const style = blur > 0 ? { filter: `blur(${blur}px)`, transform: "scale(1.15)" } : undefined;
  if (media.kind === "video") {
    return <video ref={video} className="md-cover" src={media.url} muted loop playsInline preload="metadata" style={style} onError={() => setFailed(true)} />;
  }
  return (
    <img className="md-cover" src={full ? media.url : media.preview_url ?? media.url} alt="" loading="lazy" referrerPolicy="no-referrer" draggable={false}
      style={style} onError={() => setFailed(true)} />
  );
}
