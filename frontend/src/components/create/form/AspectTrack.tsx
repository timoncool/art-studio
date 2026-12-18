import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ModelCard } from "../../../lib/art";
import { useCreate } from "../createStore";
import { chooseAspect } from "./actions";
import { reproportioned, sizeNow } from "./size";

const ratios = ["9:16", "2:3", "3:4", "1:1", "4:3", "3:2", "16:9"];
const quotient = (ratio: string) => {
  const [width, height] = ratio.split(":").map(Number);
  return width / height;
};

export default function AspectTrack({ model }: { model: ModelCard }) {
  const { t } = useTranslation();
  const aspect = useCreate(s => s.aspect);
  const budget = useCreate(s => s.budget);
  const exactSize = useCreate(s => s.exactSize);
  const [hover, setHover] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const selected = ratios.reduce((best, value, i) =>
    Math.abs(Math.log(quotient(value) / quotient(aspect))) <
    Math.abs(Math.log(quotient(ratios[best]) / quotient(aspect))) ? i : best, 0);
  const choice = { aspect, budget, exactSize };
  const size = sizeNow(model, choice);
  const preview = hover === null || ratios[hover] === aspect ? size :
    sizeNow(model, reproportioned(model, choice, ratios[hover]));
  const scale = 126 / Math.max(preview.width, preview.height);
  return (
    <div className="cr-track-inner">
      <div className="cr-aspect-rail">
        <input type="range" min={0} max={ratios.length - 1} step={1} value={selected}
          aria-label={t("create.form.aspects")} aria-valuetext={`${aspect} · ${size.width} × ${size.height}`}
          onChange={e => chooseAspect(ratios[e.currentTarget.valueAsNumber])}
          onPointerMove={e => {
            const rect = e.currentTarget.getBoundingClientRect();
            const fraction = (e.clientX - rect.left - 8) / Math.max(1, rect.width - 16);
            setHover(Math.round(Math.max(0, Math.min(1, fraction)) * (ratios.length - 1)));
          }}
          onFocus={e => setFocused(e.currentTarget.matches(":focus-visible"))}
          onBlur={() => setFocused(false)} onPointerLeave={() => setHover(null)} />
        {(focused || hover !== null) && <div className="cr-aspect-preview" aria-hidden="true"
          style={{ width: preview.width * scale, height: preview.height * scale }}>
          <span>{preview.width} × {preview.height}</span>
        </div>}
      </div>
    </div>
  );
}
