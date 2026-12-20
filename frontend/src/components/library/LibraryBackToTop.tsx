import { useEffect, useRef, useState, type RefObject } from "react";
import { ArrowUp } from "lucide-react";
import { useTranslation } from "react-i18next";

export default function LibraryBackToTop({ screen, batch }: {
  screen: RefObject<HTMLDivElement | null>; batch: boolean;
}) {
  const { t } = useTranslation();
  const anchor = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const root = screen.current;
    const element = anchor.current;
    if (!root || !element) return;
    const actions = root.querySelector<HTMLElement>(".lb-batch");
    let shown: boolean | undefined;
    const update = () => {
      const next = root.scrollTop > Math.max(240, root.clientHeight * 0.75);
      if (next !== shown) {
        shown = next;
        setVisible(next);
      }
    };
    const resize = () => {
      element.style.bottom = (12 + (actions?.offsetHeight ?? 0)) + "px";
      update();
    };
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    observer?.observe(root);
    if (actions) observer?.observe(actions);
    root.addEventListener("scroll", update, { passive: true });
    resize();
    return () => {
      observer?.disconnect();
      root.removeEventListener("scroll", update);
    };
  }, [screen, batch]);
  return <div ref={anchor} className="lb-back-anchor">
    {visible && <button type="button" className="cr-chip lb-back-top"
      aria-label={t("library.backToTop")} title={t("library.backToTop")}
      onClick={() => {
        const root = screen.current;
        if (!root) return;
        root.focus({ preventScroll: true });
        root.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
      }}><ArrowUp size={19} aria-hidden="true" /></button>}
  </div>;
}
