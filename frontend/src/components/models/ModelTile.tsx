import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpCircle, Check, CircleSlash, Clock, Coins, Download, Heart, Lock } from "lucide-react";
import { named } from "../../lib/a11y";
import type { Access, Card } from "../../lib/catalog";
import Cover from "./Cover";
import { baseWord, blurRadius, dateWord, tileMark, type Family } from "./modelsLogic";
import { useModels } from "./modelsStore";

/** The mark of an access that is not open: early access with its date, paid, gated. */
export function AccessMark({ access }: { access: Access | null }) {
  const { t, i18n } = useTranslation();
  if (!access || access.kind === "open") return null;
  if (access.kind === "paid") return <span className="md-mark" {...named(t("models.access.paid"))}><Coins size={14} /></span>;
  if (access.kind === "gated") return <span className="md-mark" {...named(t("models.access.gated"))}><Lock size={14} /></span>;
  const date = dateWord(access.until, i18n.language);
  return (
    <span className="md-mark" title={date ? t("models.access.early", { date }) : t("models.access.earlyOpen")}>
      <Clock size={14} />{date ? t("models.access.early", { date }) : t("models.access.earlyOpen")}
    </span>
  );
}

/** A model of a site in the grid: the cover fills the tile, the name and the author lie on a gradient at its bottom. */
export default function ModelTile({ card, families, tile, adult, onOpen }: { card: Card; families: Family[]; tile: number; adult: boolean; onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  const [over, setOver] = useState(false);
  const count = new Intl.NumberFormat(i18n.language, { notation: "compact", maximumFractionDigits: 1 });
  const base = baseWord(card, families);
  const key = `${card.source}:${card.id}`;
  const read = useModels((s) => s.marks[key]);
  const mark = read === undefined ? tileMark(card, null) : read;
  const level = card.cover?.adult_level ?? card.adult_level;
  return (
    <button type="button" className={`md-tile${mark ? ` ${mark}` : ""}`} data-tile={`${card.source}:${card.id}`} aria-label={card.author ? `${card.name}, ${card.author}` : card.name}
      onClick={onOpen} onMouseEnter={() => setOver(true)} onMouseLeave={() => setOver(false)} onFocus={() => setOver(true)} onBlur={() => setOver(false)}>
      <Cover media={card.cover} blur={blurRadius(card.cover?.adult_level ?? card.adult_level, tile, adult)} label={card.name} active={over} />
      <span className="md-marks">
        {mark === "installed" && <span className="md-mark good"><Check size={14} />{t("setup.installed")}</span>}
        {mark === "outdated" && <span className="md-mark warn"><ArrowUpCircle size={14} />{t("models.mark.outdated")}</span>}
        {level > 0 && <span className="md-mark mono" {...named(t("models.adultLevel", { level }))}>18+</span>}
        <AccessMark access={card.access} />
        {!card.family && <span className="md-mark warn" {...named(t("models.noRecipe"))}><CircleSlash size={14} /></span>}
      </span>
      <span className="md-cap">
        <span className="md-chips">
          <span className="md-chip" title={card.sub_kind ?? undefined}>{t(`models.kind.${card.kind}`)}</span>
          {base && <span className="md-chip">{base}</span>}
        </span>
        <b>{card.name}</b>
        {card.author && <small>{card.author}</small>}
        {(card.downloads != null || card.likes != null) && (
          <span className="md-stats mono">
            {card.downloads != null && <span title={t("models.downloads")}><Download size={12} />{count.format(card.downloads)}</span>}
            {card.likes != null && <span title={t("models.likes")}><Heart size={12} />{count.format(card.likes)}</span>}
          </span>
        )}
      </span>
    </button>
  );
}
