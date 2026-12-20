import "./pageBoundary.css";
import { useEffectEvent, useLayoutEffect, useRef } from "react";

/** Observe the real end of the result list, after any virtual padding. Each
 * cursor owns one observation; loading, failure and query changes unmount it. */
export default function PageBoundary({ load }: { load: () => void }) {
  const marker = useRef<HTMLDivElement>(null);
  const request = useEffectEvent(load);
  useLayoutEffect(() => {
    const element = marker.current;
    if (!element) return;
    const root = element.closest(".lb-screen, .cr-gallery-scroll, .lx-archive-results");
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (!active || !entries.some(entry => entry.isIntersecting)) return;
      active = false;
      observer.disconnect();
      request();
    }, { root, rootMargin: "0px 0px 320px 0px" });
    observer.observe(element);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, []);
  return <div ref={marker} data-page-boundary="" aria-hidden="true" style={{ height: 1, flexShrink: 0 }} />;
}
