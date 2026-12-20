import { useEffect, useState } from "react";
import { art } from "../../lib/art";
import type { LightboxItem } from "./lightboxLogic";

// The source is an uploaded file, not an indexed work. It may already have expired.
export function useCompareInput(input?: string): LightboxItem | null {
  const [source, setSource] = useState<LightboxItem | null>(null);
  useEffect(() => {
    if (!input) return;
    const image = new Image();
    image.onload = () => setSource({
      id: "input:" + input, input, width: image.naturalWidth, height: image.naturalHeight, prompt: "",
    });
    image.onerror = () => setSource(null);
    image.src = art.inputUrl(input);
    return () => { image.onload = null; image.onerror = null; };
  }, [input]);
  return input && source?.input === input ? source : null;
}
