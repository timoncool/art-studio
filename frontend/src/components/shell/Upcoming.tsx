import { useTranslation } from "react-i18next";
import { Camera, Clapperboard, Diamond, Blocks, Box, Image, Layers3, SlidersHorizontal, Sparkles, Workflow } from "lucide-react";
import "./upcoming.css";

type Section = "animations" | "scenarios" | "plugins" | "training";
const artwork = {
  scenarios: [Image, Workflow, Sparkles],
  plugins: [Box, Blocks, SlidersHorizontal],
  animations: [Diamond, Clapperboard, Camera],
  training: [Image, Layers3, Box],
} as const;

// A single non-interactive illustration, never disabled or fake actions.
export default function Upcoming({ section }: { section: Section }) {
  const { t } = useTranslation();
  const [Left, Main, Right] = artwork[section];
  return <section className="art-upcoming" data-screen={section} aria-labelledby="upcoming-heading">
    <div className="art-upcoming-copy">
      <div className="art-upcoming-figure" aria-hidden="true">
        <svg viewBox="0 0 320 140" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M58 62H93Q102 62 102 71T111 80H138 M182 60H209Q218 60 218 69T227 78H262" strokeDasharray="4 5" />
          <circle cx="102" cy="71" r="3" fill="currentColor" /><circle cx="218" cy="69" r="3" fill="currentColor" />
          <path d="M178 16v10m-5-5h10 M83 98v6m-3-3h6 M233 36v8m-4-4h8" strokeLinecap="round"/>
        </svg>
        <span><Left size={22} /></span><span><Main size={34} strokeWidth={1.6}/></span><span><Right size={22} /></span>
      </div>
      <div className="art-upcoming-badge">{t("upcoming.status")}</div>
      <h1 id="upcoming-heading">{t(`rail.${section}`)}</h1>
      <p>{t(`upcoming.${section}`)}</p>
    </div>
  </section>;
}
