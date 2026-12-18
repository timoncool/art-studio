import { familyCoverMedia } from "../../lib/familyCovers";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpCircle, BellOff, Check, CircleSlash, Clock, Coins, Download, Heart, ImageOff, Lock, Split, Star } from "lucide-react";
import { named } from "../../lib/a11y";
import { pickKey } from "../../lib/keyStore";
import type { Access, Card } from "../../lib/catalog";
import Cover from "./Cover";
import { baseWord, blurRadius, dateWord, HOVER_STEP_MS, menuAt, tileMark, tileQuants, type Family, type Ignored, type MenuAt, type Owned } from "./modelsLogic";
import { useModels } from "./modelsStore";
import { usePicks } from "./picksStore";

const TILE_KEYS: readonly string[] = ["models-mark", "models-open", "models-download"];
const TILE_LOOSE: readonly string[] = ["models-mark"];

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

const HOVER_DWELL_MS = 700;

/**
 * A model of a site in the grid: the cover fills the tile, the name and the author lie on a gradient at its bottom.
 * Under the pointer the tile walks through the model's examples, read once after a pause; a video cover plays instead.
 */
export default function ModelTile({ card, families, tile, adult, owned, ignored, favourite, onOpen, onMenu }: {
  card: Card; families: Family[]; tile: number; adult: boolean; owned: Owned; ignored: Ignored; favourite: boolean; onOpen: () => void; onMenu: (at: MenuAt) => void;
}) {
  const { t, i18n } = useTranslation();
  const [over, setOver] = useState(false);
  const [step, setStep] = useState(0);
  const count = new Intl.NumberFormat(i18n.language, { notation: "compact", maximumFractionDigits: 1 });
  const base = baseWord(card, families);
  const key = `${card.source}:${card.id}`;
  const lineage = useModels((s) => s.lineages[key]);
  const pictures = useModels((s) => s.pictures[key]);
  const unread = useModels((s) => s.pictureProblems[key]);
  const picked = usePicks((s) => s.picks.some((one) => one.key === key));
  const mark = tileMark(card, owned, lineage, ignored);
  const quants = tileQuants(lineage);
  const level = card.cover?.adult_level ?? card.adult_level;
  const still = card.cover?.kind !== "video";
  const walks = over && still && !!pictures && pictures.length > 1;

  useEffect(() => {
    if (!over || !still) return;
    const dwell = window.setTimeout(() => { void useModels.getState().hover({ source: card.source, id: card.id }); }, HOVER_DWELL_MS);
    return () => window.clearTimeout(dwell);
  }, [over, still, card.source, card.id]);
  useEffect(() => {
    if (!walks) return;
    const timer = window.setInterval(() => setStep((now) => now + 1), HOVER_STEP_MS);
    return () => window.clearInterval(timer);
  }, [walks]);

  // The first example is the cover as a rule, so the walk starts from the second.
  const shown = walks ? pictures[(step + 1) % pictures.length] : card.cover ?? familyCoverMedia(card.family, card.id);
  const toggle = () => usePicks.getState().toggle({ source: card.source, id: card.id, name: card.name, url: card.url });
  return (
    <div className="md-tilebox">
      <button type="button" className={`md-tile${mark ? ` ${mark}` : ""}${picked ? " picked" : ""}`} data-tile={key} aria-label={card.author ? `${card.name}, ${card.author}` : card.name}
        onClick={(event) => (event.ctrlKey || event.metaKey || event.shiftKey ? toggle() : onOpen())}
        onKeyDown={(event) => {
          const hit = pickKey(event, TILE_KEYS, TILE_LOOSE);
          if (hit?.id === "models-mark") { event.preventDefault(); toggle(); }
          else if (hit?.id === "models-open") { if (event.key !== "Enter") { event.preventDefault(); onOpen(); } }
          else if (hit?.id === "models-download") { event.preventDefault(); usePicks.getState().download(); }
          else if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) event.preventDefault();
        }}
        onKeyUp={(event) => { if (event.key === " ") event.preventDefault(); }}
        onContextMenu={(event) => { event.preventDefault(); onMenu(menuAt(event)); }}
        onMouseEnter={() => setOver(true)} onMouseLeave={() => setOver(false)} onFocus={() => setOver(true)} onBlur={() => setOver(false)}>
        <Cover key={shown?.url} media={shown} blur={blurRadius(shown ? shown.adult_level : level, tile, adult)} label={card.name} active={over} />
        <span className="md-marks">
        {mark === "installed" && <span className="md-mark good"><Check size={14} />{t("setup.installed")}</span>}
        {mark === "outdated" && <span className="md-mark warn"><ArrowUpCircle size={14} />{t("models.mark.outdated")}</span>}
        {mark === "otherBase" && <span className="md-mark" title={t("models.alert.otherBaseHint")}><Check size={14} className="good" /><Split size={14} />{t("models.alert.otherBase")}</span>}
        {favourite && <span className="md-mark" {...named(t("models.fav.mark"))}><Star size={14} /></span>}
        {mark && ignored.model && <span className="md-mark" {...named(t("models.ignore.modelOn"))}><BellOff size={14} /></span>}
        {level > 0 && <span className="md-mark mono" {...named(t("models.adultLevel", { level }))}>18+</span>}
        <AccessMark access={card.access} />
        {!card.family && <span className="md-mark warn" {...named(t("models.noRecipe"))}><CircleSlash size={14} /></span>}
          {unread && over && <span className="md-mark warn" {...named(t("models.picturesUnread", { why: unread.seconds !== null ? t("models.error.wait", { seconds: unread.seconds }) : unread.text ?? t("models.error.offline") }))}><ImageOff size={14} /></span>}
        </span>
        <span className="md-cap">
        <span className="md-chips">
          <span className="md-chip" title={card.sub_kind ?? undefined}>{t(`models.kind.${card.kind}`)}</span>
          {base && <span className="md-chip">{base}</span>}
          {quants.map((quant) => <span key={quant} className="md-chip mono">{quant}</span>)}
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
      <button type="button" role="checkbox" aria-checked={picked} className={`md-check${picked ? " on" : ""}`} {...named(t("models.pick.tile", { name: card.name }))} onClick={toggle}>
        {picked && <Check size={14} />}
      </button>
    </div>
  );
}
