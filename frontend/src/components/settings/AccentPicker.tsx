import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Palette, Pipette } from "lucide-react";
import { ACCENT_EVENT, MIN_CONTRAST, SWATCHES, parseHex, savedAccent, setAccent, textOn, toHex } from "../../lib/accent";
import Hint from "../Hint";

const ink = (fill: string): string => {
  const rgb = parseHex(fill);
  return rgb ? toHex(textOn(rgb)) : "";
};

/** The accent of the window: the studio's own, a swatch or any colour; the choice is on the page at once. */
export default function AccentPicker() {
  const { t } = useTranslation();
  const [accent, setKept] = useState<string | null>(savedAccent);
  const customId = useId();
  const labelId = useId();
  useEffect(() => {
    const heard = (event: Event) => setKept((event as CustomEvent<string | null>).detail);
    window.addEventListener(ACCENT_EVENT, heard);
    return () => window.removeEventListener(ACCENT_EVENT, heard);
  }, []);
  const swatch = SWATCHES.find((one) => one.fill === accent);
  const custom = accent !== null && !swatch;
  const ring = (on: boolean) => `grid h-7 w-7 place-items-center rounded-full border transition ${on ? "border-[var(--color-text)]" : "border-[var(--color-border)] hover:border-[var(--color-muted)]"}`;
  return (
    <div className="flex items-center gap-3 px-3 py-2.5" data-settings-part="accent">
      <Palette size={15} className="shrink-0 text-[var(--color-accent-2)]" />
      <div className="min-w-0 flex-1">
        <span id={labelId} className="block text-[13px] font-medium">{t("frame.accent.label")} <Hint text={t("frame.tips.accent", { ratio: MIN_CONTRAST })} /></span>
        <span className="block text-[11px] leading-snug text-[var(--color-muted)]">{t("frame.accent.hint")}</span>
      </div>
      <div role="radiogroup" aria-labelledby={labelId} className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        <button type="button" role="radio" aria-checked={accent === null} title={t("frame.accent.own")} aria-label={t("frame.accent.own")} onClick={() => setAccent(null)}
          className={`${ring(accent === null)} bg-[var(--color-band-2)] text-[var(--color-on-accent)]`}>{accent === null && <Check size={13} />}</button>
        {SWATCHES.map((one) => (
          <button key={one.id} type="button" role="radio" aria-checked={accent === one.fill} title={t(`frame.accent.${one.id}`)} aria-label={t(`frame.accent.${one.id}`)}
            onClick={() => setAccent(one.fill)} style={{ background: one.fill, color: ink(one.fill) }} className={ring(accent === one.fill)}>{accent === one.fill && <Check size={13} />}</button>
        ))}
        <label htmlFor={customId} role="radio" aria-checked={custom} title={t("frame.accent.custom")}
          style={custom ? { background: accent, color: ink(accent) } : undefined} className={`${ring(custom)} relative cursor-pointer text-[var(--color-muted)]`}>
          {custom ? <Check size={13} /> : <Pipette size={13} />}
          <input id={customId} type="color" value={accent ?? SWATCHES[0].fill} onChange={(event) => setAccent(event.target.value)} aria-label={t("frame.accent.custom")}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
        </label>
      </div>
    </div>
  );
}
