import { useEffect, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, ChevronRight, Download, ExternalLink, RefreshCw, SlidersHorizontal, Star } from "lucide-react";
import { named } from "../../lib/a11y";
import { fmtBytes } from "../../lib/format";
import type { FamilyView, Overview, SetView } from "../../lib/families";
import { applySettings } from "./applySettings";
import { chosenVariant, countOf, criteriaOf, engineBytes, engineNeed, engineOf, formatText, leastGb, membersOf, quantMark, recommendedIn, slotChoices, usableCard, wantedOf } from "./familiesLogic";
import { useFamilies } from "./familiesStore";
import { CompatPlate, FitBadge, PartsList } from "./FamilyBits";
import Failure from "./Failure";
import "./families.css";

function Count({ count }: { count: { done: number; total: number; complete: boolean } }) {
  const { t } = useTranslation();
  if (count.total === 0) return <small className="md-quiet">{t("models.families.noFiles")}</small>;
  return <small className={`fm-count${count.complete ? " done" : ""}`}>{count.complete ? <><Check size={12} />{t("models.families.whole")}</> : t("models.families.filesOf", { done: count.done, count: count.total })}</small>;
}

function stepQuant(event: KeyboardEvent<HTMLDivElement>, family: FamilyView) {
  const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
  if (!forward && event.key !== "ArrowLeft" && event.key !== "ArrowUp") return;
  const { quants, chooseQuant } = useFamilies.getState();
  const names = family.variants.map((variant) => variant.quant);
  if (names.length === 0) return;
  const at = Math.max(0, names.indexOf(chosenVariant(family, quants[family.id] ?? null)?.quant ?? ""));
  const to = names[(at + (forward ? 1 : names.length - 1)) % names.length];
  event.preventDefault();
  chooseQuant(family.id, to);
  const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>("button");
  buttons[names.indexOf(to)]?.focus();
}

function Quants({ overview, family }: { overview: Overview; family: FamilyView }) {
  const { t } = useTranslation();
  const chosen = useFamilies((s) => s.quants[family.id] ?? null);
  const taken = chosenVariant(family, chosen);
  return (
    <section className="fm-section" aria-label={t("models.families.quant")}>
      <span className="md-kick">{t("models.families.quant")}</span>
      <div className="fm-quants" role="radiogroup" aria-label={t("models.families.quant")} onKeyDown={(event) => stepQuant(event, family)}>
        {family.variants.map((variant) => {
          const mark = quantMark(variant);
          const on = taken?.quant === variant.quant;
          return (
            <button key={variant.quant} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className={`md-pick${on ? " on" : ""}`}
              title={formatText(overview, variant.format)} onClick={() => useFamilies.getState().chooseQuant(family.id, variant.quant)}>
              <b>{variant.quant}</b> <span className="mono">{fmtBytes(variant.bytes)}</span>
              <FitBadge fit={variant.fit} />
              {mark && <span className="fm-qmark">{t(mark === "picked" ? "models.families.quantPicked" : "models.families.quantInstalled")}</span>}
            </button>
          );
        })}
      </div>
      {taken && <p className="md-quiet">{formatText(overview, taken.format)}</p>}
      {family.pick && <p className="md-quiet">{family.pick.text}</p>}
    </section>
  );
}

function Detail({ overview, family }: { overview: Overview; family: FamilyView }) {
  const { t } = useTranslation();
  const chosen = useFamilies((s) => s.quants[family.id] ?? null);
  const cards = useFamilies((s) => s.cards);
  const wanted = wantedOf(family, chosen);
  const criteria = criteriaOf(family, chosen);
  const gb = leastGb(family.memory_min_bytes);
  const choices = slotChoices(family);
  const usable = usableCard(family, cards);
  return (
    <div className="fm-detail">
      {gb !== null && <p className="fm-memory">{t("models.families.memory", { gb })}</p>}
      {family.variants.length > 0 && <Quants overview={overview} family={family} />}
      <section className="fm-section">
        <span className="md-kick">{t("models.families.parts")}</span>
        <PartsList files={wanted.files} />
        {choices.map((choice) => (
          <p key={choice.slot} className="md-quiet">{choice.taken
            ? t("models.families.choices", { slot: choice.label, taken: choice.taken.name, others: choice.others.map((file) => file.name).join(", ") })
            : t("models.families.choicesNone", { slot: choice.label, others: choice.others.map((file) => file.name).join(", ") })}</p>
        ))}
        {!wanted.exact && <p className="md-quiet">{t("models.families.partsPending")}</p>}
        {wanted.exact && wanted.missing.length > 0 && (
          <div className="fm-row">
            {wanted.missing.map((file) => (
              <button key={file.id} type="button" className="cr-chip" onClick={() => useFamilies.getState().askFamily(family.id, [file.id])}>
                <Download size={14} />{t("models.families.getPart", { name: file.name, size: fmtBytes(file.bytes) })}
              </button>
            ))}
          </div>
        )}
      </section>
      <section className="fm-section">
        <span className="md-kick">{t("models.families.criteria")}</span>
        <ul className="fm-criteria">
          {criteria.bytes !== null && <li>{t("models.families.size", { size: fmtBytes(criteria.bytes), quant: criteria.quant ?? "" })}</li>}
          {criteria.steps !== null && <li>{t("models.families.steps", { count: criteria.steps })}</li>}
          <li>{criteria.licence ?? t("models.families.licenceUnknown")}{family.licence.url && <a href={family.licence.url} target="_blank" rel="noopener noreferrer" {...named(t("models.families.licenceOpen"))}><ExternalLink size={12} /></a>}</li>
          <li>{t(criteria.onRequest ? "models.families.onRequest" : "models.families.open")}</li>
        </ul>
      </section>
      <p className="md-quiet">{overview.lora_any_format}</p>
      <p className="md-quiet">{family.compat.text}</p>
      <div className="fm-row">
        <button type="button" className="md-btn" disabled={!usable} title={usable ? t("models.families.applyHint", { name: family.name }) : t("models.families.applyNone")} onClick={() => applySettings(family)}>
          <SlidersHorizontal size={14} />{t("models.families.apply")}
        </button>
      </div>
    </div>
  );
}

function FamilyCard({ overview, family }: { overview: Overview; family: FamilyView }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const chosen = useFamilies((s) => s.quants[family.id] ?? null);
  const engine = useFamilies((s) => engineBytes(engineNeed(family, s.cards, s.components)));
  const wanted = wantedOf(family, chosen);
  const fit = wanted.variant?.fit ?? family.pick?.fit ?? null;
  const missing = wanted.missing.length;
  const lacks = wanted.missing.map((file) => file.name).join(", ");
  return (
    <article className={`fm-card${wanted.complete ? "" : " incomplete"}`} aria-label={family.name} data-family={family.id}>
      <header className="fm-head">
        <button type="button" className="fm-open" aria-expanded={open} {...named(t("models.families.details", { name: family.name }))} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}<b>{family.name}</b>
        </button>
        {recommendedIn(overview, family) && <span className="fm-reco" title={t("models.families.recommendedHint")}><Star size={12} />{t("models.families.recommended")}</span>}
        <CompatPlate state={family.compat.state} text={family.compat.text} />
        {fit && <FitBadge fit={fit} title={family.pick?.text} />}
        {wanted.exact && <Count count={wanted} />}
        <span className="md-grow" />
        {missing > 0 && (
          <button type="button" className="md-btn main" onClick={() => useFamilies.getState().askFamily(family.id)}>
            <Download size={14} />{t(wanted.exact ? "models.families.getAll" : "models.families.getAllLeast", { size: fmtBytes(wanted.missingBytes + engine) })}
          </button>
        )}
      </header>
      {missing > 0 && <p className="fm-lacks">{t("models.families.lacks", { names: lacks })}</p>}
      {open && <Detail overview={overview} family={family} />}
    </article>
  );
}

function SetHead({ overview, set }: { overview: Overview; set: SetView }) {
  const { t } = useTranslation();
  const engine = useFamilies((s) => engineBytes(engineOf(overview, { set: set.id }, s.cards, s.components)));
  return (
    <div className="fm-sethead">
      <div className="fm-row">
        <b>{set.name}</b>
        {set.recommended && <span className="fm-reco" title={t("models.families.recommendedHint")}><Star size={12} />{t("models.families.recommended")}</span>}
        <CompatPlate state={set.compat.state} text={set.compat.text} />
        {set.fit && <FitBadge fit={set.fit} />}
        <Count count={countOf(set)} />
        <span className="md-grow" />
        {!set.complete && set.missing.length > 0 && (
          <button type="button" className="md-btn main" onClick={() => useFamilies.getState().askSet(set.id)}>
            <Download size={14} />{t("models.families.installSet", { name: set.name, size: fmtBytes(set.missing_bytes + engine) })}
          </button>
        )}
      </div>
      <p className="md-quiet">{set.role_text} · {t("models.families.forGb", { gb: set.for_gb.from })}</p>
    </div>
  );
}

type RefusalKey = "models.families.refusedNet" | "models.families.refusedForeign" | "models.families.refusedNewer" | "models.families.refusedNotKept" | "models.families.refusedKept";

/** What a refused catalogue says by its kind: the address and status of the refusal go to the service's log, not here. */
function refusalText(code: string): RefusalKey {
  if (code === "unreachable") return "models.families.refusedNet";
  if (code === "unsigned" || code === "signature_mismatch" || code === "other_product") return "models.families.refusedForeign";
  if (code === "schema_version") return "models.families.refusedNewer";
  if (code === "not_kept") return "models.families.refusedNotKept";
  return "models.families.refusedKept";
}

export default function FamilyBlock({ recommendedOnly = false }: { recommendedOnly?: boolean }) {
  const { t } = useTranslation();
  const overview = useFamilies((s) => s.overview);
  const phase = useFamilies((s) => s.phase);
  const problem = useFamilies((s) => s.problem);
  const refreshing = useFamilies((s) => s.refreshing);
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => { void useFamilies.getState().load(); }, []);
  const failure = problem ? <Failure row view={problem} onRetry={() => { void useFamilies.getState().load(); }} /> : null;
  if (phase === "failed" && failure) return failure;
  if (!overview) return <div className="md-rowline" role="status">{t("models.loading")}</div>;
  if (overview.sets.length === 0) return <p className="md-quiet">{t("models.families.none")}</p>;
  const reco = overview.sets.find((one) => one.id === overview.recommended_set) ?? null;
  if (recommendedOnly && !reco) return <p className="md-quiet">{t("models.families.noRecommended")}</p>;
  const set = (recommendedOnly ? reco : overview.sets.find((one) => one.id === picked) ?? reco ?? overview.sets[0]) ?? overview.sets[0];
  return (
    <section className="fm-block" aria-label={t("models.families.title")}>
      {failure}
      <div className="fm-row">
        <span className="md-kick">{t(recommendedOnly ? "models.recommended" : "models.families.title")}</span>
        <span className="md-quiet fm-space">{overview.free_bytes === null ? t("models.families.spaceUnknown", { used: fmtBytes(overview.on_disk_bytes) }) : t("models.families.space", { used: fmtBytes(overview.on_disk_bytes), free: fmtBytes(overview.free_bytes) })}</span>
        <span className="md-grow" />
        <button type="button" className="md-btn" disabled={refreshing || overview.offline} title={overview.offline ? t("models.families.offline") : t("models.families.refreshHint")} onClick={() => { void useFamilies.getState().refresh(); }}>
          <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />{t("models.families.refresh")}
        </button>
      </div>
      {overview.refused && overview.refused.code === "not_published" && <p className="md-note md-quiet" role="status">{t("models.families.notPublished")}</p>}
      {overview.refused && overview.refused.code !== "not_published" && (
        <p className="md-note bad" role="alert">
          {t(refusalText(overview.refused.code))} <span className="mono">({overview.refused.code})</span>
        </p>
      )}
      {!recommendedOnly && (
        <div className="md-bases" role="group" aria-label={t("models.families.sets")}>
          {overview.sets.map((one) => (
            <button key={one.id} type="button" className={`md-pick${one.id === set.id ? " on" : ""}`} aria-pressed={one.id === set.id} onClick={() => setPicked(one.id)}>
              {one.complete && <Check size={12} {...named(t("models.families.whole"))} />}{one.name}
            </button>
          ))}
        </div>
      )}
      <SetHead overview={overview} set={set} />
      <div className="fm-cards">
        {membersOf(overview, set).map((family) => <FamilyCard key={family.id} overview={overview} family={family} />)}
      </div>
    </section>
  );
}
