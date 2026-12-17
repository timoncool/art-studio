import type { ParseKeys } from "i18next";
import { useEffect, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, ChevronRight, Download, ExternalLink, RefreshCw, SlidersHorizontal, Sparkles, Star } from "lucide-react";
import { named } from "../../lib/a11y";
import { fmtBytes } from "../../lib/format";
import { familyCoverUrl } from "../../lib/familyCovers";
import { setSizes, type FamilyView, type Overview, type SelectionRow, type SetView, type Variant } from "../../lib/families";
import { checkProgram, shellChanged, useUpdateCheck } from "../../lib/shell";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { askPromptFocus } from "../create/promptFocus";
import { categoryLabel, matchesCatalogue } from "./catalogueSearch";
import { applySettings, supportsPreset } from "./applySettings";
import { catalogueLine, chosenVariant, engineBytes, engineNeed, engineOf, fitOf, formatText, leastGb, membersOf, quantMark, slotChoices, statusOf, usableCard, wantedOf, type StatusView } from "./familiesLogic";
import { useFamilies } from "./familiesStore";
import { PartsList } from "./FamilyBits";
import Failure from "./Failure";
import StatusLine, { StatusIcon, StatusReason } from "./StatusLine";
import "./families.css";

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

function Quants({ overview, family, taken }: { overview: Overview; family: FamilyView; taken: Variant | null }) {
  const { t } = useTranslation();
  return (
    <section className="fm-section" aria-label={t("models.families.quant")}>
      <span className="md-kick">{t("models.families.quant")}</span>
      <div className="fm-quants" role="radiogroup" aria-label={t("models.families.quant")} onKeyDown={(event) => stepQuant(event, family)}>
        {family.variants.map((variant) => {
          const mark = quantMark(variant);
          const on = taken?.quant === variant.quant;
          const { exception } = statusOf({ ...fitOf(family, variant), compat: null });
          return (
            <button key={variant.quant} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className={`md-pick${on ? " on" : ""}`}
              onClick={() => useFamilies.getState().chooseQuant(family.id, variant.quant)}>
              <b>{variant.quant}</b> <span className="mono">{fmtBytes(variant.bytes)}</span>
              {exception && <StatusIcon tone={exception.tone} />}
              {mark && <span className="fm-qmark">{t(mark === "picked" ? "models.families.quantPicked" : "models.families.quantInstalled")}</span>}
            </button>
          );
        })}
      </div>
      {taken && <p className="md-quiet">{formatText(overview, taken.format)}</p>}
    </section>
  );
}

export function FamilyAccess({ family }: { family: Pick<FamilyView, "licence" | "access" | "original_access"> }) {
  const { t } = useTranslation();
  const { licence, access, original_access } = family;
  return (
    <>
      <li>{licence.name ?? t("models.families.licenceUnknown")}{licence.url && <a href={licence.url} target="_blank" rel="noopener noreferrer" {...named(t("models.families.licenceOpen"))}><ExternalLink size={12} /></a>}</li>
      <li>{t(access === "on_request" ? "models.families.onRequest" : "models.families.open")}</li>
      {original_access != null && original_access !== access && (
        <li>{t(original_access === "on_request" ? "models.families.originalOnRequest" : "models.families.originalOpen")}</li>
      )}
    </>
  );
}

const criterionKeys = [
  ["edit", "runs.operation.edit"],
  ["edit_by_words", "models.families.selection.editWords"],
  ["edit_by_references", "models.families.selection.editReferences"],
  ["mask", "models.families.selection.mask"],
  ["references", "models.families.selection.references"],
  ["composition", "models.families.selection.composition"],
  ["control", "create.layer.control"],
  ["controlnet", "models.families.selection.controlnet"],
] as const;
const criterionLabels = new Map<string, (typeof criterionKeys)[number][1]>(criterionKeys);

const modeKeys = [
  ["create", "runs.operation.create"],
  ["edit", "runs.operation.edit"],
  ["fill", "runs.operation.fill"],
  ["refine", "runs.operation.refine"],
  ["upscale", "runs.operation.upscale"],
  ["extend", "runs.operation.extend"],
] as const;
const modeLabels = new Map<string, (typeof modeKeys)[number][1]>(modeKeys);

export function SelectionPlatforms({ row }: { row: SelectionRow }) {
  const { t, i18n } = useTranslation();
  const unknown = t("runs.source.none");
  const number = new Intl.NumberFormat(i18n.language);
  const list = new Intl.ListFormat(i18n.language);
  return (
    <li className="w-full min-w-0 max-w-full [overflow-wrap:anywhere]">
      {t("runs.col.build")}{row.platforms.length === 0 && <>: {unknown}</>}
      {row.platforms.length > 0 && (
        <ul>
          {row.platforms.map((build) => (
            <li key={JSON.stringify([build.platform, build.release, build.build])}>
              {build.platform} · {build.build} · {build.release}: {t(build.status === "published_match"
                ? "models.families.selection.publishedMatch" : "models.families.selection.unverified")}
            </li>
          ))}
        </ul>
      )}
      {row.recorded.length > 0 && (
        <>
          {t("models.families.selection.recorded")}
          <ul>
            {row.recorded.map((entry) => (
              <li key={JSON.stringify([entry.platform, entry.release, entry.build])}>
                {list.format([row.quant, ...(entry.identity ? Object.values(entry.identity.component_ids) : entry.components)]
                  .filter((part): part is string => part !== null))}
                {" · "}{entry.platform} · {entry.build} · {entry.release}
                {" · "}{list.format(entry.modes.map((mode) => t(modeLabels.get(mode) ?? "runs.source.none")))}
                {" · "}{entry.hardware} · {number.format(entry.width)} × {number.format(entry.height)}
                {" · "}{t("create.steps")}: {entry.step_range
                  ? t("create.form.help.range", { min: number.format(entry.step_range.min), max: number.format(entry.step_range.max) })
                  : unknown}
                {" · "}<a href={entry.source} target="_blank" rel="noopener noreferrer" className="underline focus-visible:outline-2 focus-visible:outline-offset-2">
                  {t("runs.activity.source")}
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </li>
  );
}

function Detail({ overview, status }: { overview: Overview; status: Extract<StatusView, { kind: "family" }> }) {
  const { t, i18n } = useTranslation();
  const { family, wanted } = status;
  const cards = useFamilies((s) => s.cards);
  const row = family.selection?.find((row) => row.quant === (wanted.variant?.quant ?? null));
  const unknown = t("runs.source.none");
  const number = new Intl.NumberFormat(i18n.language);
  const list = new Intl.ListFormat(i18n.language);
  const claims = (codes: string[]) => codes.length === 0 ? unknown
    : list.format(codes.map((code) => t(criterionLabels.get(code) ?? "runs.source.none")));
  const quantException = statusOf({ ...fitOf(family, wanted.variant), compat: null }).exception;
  const compatException = statusOf({ kind: "fit", fit: null, fitText: null, compat: family.compat }).exception;
  const gb = leastGb(family.memory_min_bytes);
  const choices = slotChoices(family);
  const usable = usableCard(family, cards);
  return (
    <div className="fm-detail">
      {gb !== null && <p className="fm-memory">{t("models.families.memory", { gb })}</p>}
      {family.variants.length > 0 && <Quants overview={overview} family={family} taken={wanted.variant} />}
      <StatusReason exception={quantException} />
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
        {row ? (
          <ul className="fm-criteria min-w-0 [overflow-wrap:anywhere]">
            <li>{row.bytes !== null ? t("models.families.size", { size: fmtBytes(row.bytes), quant: row.quant }) : t("models.families.noFilesShort")}</li>
            <FamilyAccess family={row} />
            <li>{row.default_steps !== null ? t("models.families.steps", { count: row.default_steps }) : <>{t("create.steps")}: {unknown}</>}</li>
            <li>{row.need ? (
              <>{t("models.families.selection.resident")}: {fmtBytes(row.need.resident_bytes)} · {t("models.families.selection.swap")}: {fmtBytes(row.need.swap_bytes)}</>
            ) : <>{t("models.families.selection.resident")}: {unknown}</>}</li>
            <li>{t("runs.operation.edit")}: {claims(row.edit_claims)}</li>
            <li>{t("create.layer.control")}: {claims(row.control_claims)}</li>
            <li>{t("create.layer.lora")}: {row.lora_enabled_here ? t("models.compat.works") : unknown} · {t("lora.defaultWeight", { value: number.format(row.lora_weight) })}</li>
            {row.configuration && (
              <li className="w-full">
                {t(row.configuration === "plan" ? "models.families.selection.plan" : "models.families.selection.localUnverified")}
                {row.parts.length > 0 && <> · {list.format(row.parts.map((part) => part.name))}</>}
              </li>
            )}
            <SelectionPlatforms row={row} />
          </ul>
        ) : <p className="md-quiet">{t("models.families.selection.unavailable")}</p>}
      </section>
      {family.optional_files?.map((file) => (
        <div className="fm-row" key={file.id}>
          <span>{file.name}</span>
          {file.presence === "installed" ? <span className="md-quiet">{t("setup.installed")}</span> :
            <button type="button" className="md-btn" onClick={() => useFamilies.getState().askFamily(family.id, [file.id], true)}>
              <Download size={14} />{t("models.families.installSet", { name: file.name, size: fmtBytes(file.bytes) })}
            </button>}
        </div>
      ))}
      <p className="md-quiet">{overview.lora_any_format}</p>
      <StatusReason exception={compatException} />
      <div className="fm-row">
        <button type="button" className="md-btn" disabled={!usable} onClick={() => applySettings(family)}>
          <SlidersHorizontal size={14} />{t("models.families.apply")}
        </button>
        {family.presets?.map((preset) => (
          <button key={preset.name} type="button" className="md-btn" disabled={!usable || !supportsPreset(preset)}
            onClick={() => applySettings(family, preset)}>
            <SlidersHorizontal size={14} />{preset.name}
          </button>
        ))}
        {!usable && <p className="md-quiet">{t("models.families.applyFirst", { name: family.name })}</p>}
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
  const status = { kind: "family", family, wanted } as const;
  const missing = wanted.missing.length;
  const lacks = wanted.missing.map((file) => file.name).join(", ");
  return (
    <article className="fm-card" aria-label={family.name} data-family={family.id}>
      <header className="fm-head">
        <button type="button" className="fm-open" aria-expanded={open} {...named(t("models.families.details", { name: family.name }))} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}<b>{family.name}</b>
        </button>
        <StatusLine view={status} showReason={!open} />
        <span className="md-grow" />
        {missing > 0 && (
          <button type="button" className="md-btn main" onClick={() => useFamilies.getState().askFamily(family.id)}>
            <Download size={14} />{t(wanted.exact ? "models.families.getAll" : "models.families.getAllLeast", { size: fmtBytes(wanted.missingBytes + engine) })}
          </button>
        )}
      </header>
      {missing > 0 && <p className="md-quiet fm-lacks">{t("models.families.lacks", { names: lacks })}</p>}
      {open && <Detail overview={overview} status={status} />}
    </article>
  );
}

function SetHead({ overview, set }: { overview: Overview; set: SetView }) {
  const { t } = useTranslation();
  const { total } = setSizes(set);
  const engine = useFamilies((s) => engineBytes(engineOf(overview, { set: set.id }, s.cards, s.components)));
  return (
    <div className="fm-sethead">
      <div className="fm-row">
        <b>{set.name}</b>
        <StatusLine view={{ kind: "set", set }} />
        <span className="md-grow" />
        {!set.complete && set.missing.length > 0 && (
          <button type="button" className="md-btn main" onClick={() => useFamilies.getState().askSet(set.id)}>
            <Download size={14} />{t("models.families.installSet", { name: set.name, size: fmtBytes(set.missing_bytes + engine) })}
          </button>
        )}
      </div>
      <p className="md-quiet">{set.role_text} · {t("models.families.forGb", { gb: set.for_gb.from })}{total !== null && <> · {t("firstRun.total", { size: fmtBytes(total) })}</>}</p>
    </div>
  );
}

type SetCategory = string;

const SET_CATEGORIES = [
  { id: "all", key: "models.sets.all" },
  { id: "flagships", key: "models.sets.flagships" },
  { id: "photo", key: "models.sets.photo" },
  { id: "text", key: "models.sets.text" },
  { id: "edit", key: "models.sets.edit" },
  { id: "light", key: "models.sets.light" },
] as const satisfies readonly { id: SetCategory; key: ParseKeys }[];

const ROLE_KEY = {
  main: "models.sets.flagships",
  top: "models.sets.badgeTop",
  photo: "models.sets.photo",
  text: "models.sets.text",
  composition: "models.sets.edit",
  light: "models.sets.light",
} as const satisfies Record<string, ParseKeys>;

function matchesCategory(set: SetView, category: SetCategory): boolean {
  switch (category) {
    case "all": return true;
    case "flagships": return set.role === "main" || set.role === "top" || set.role === "primary";
    case "photo": return set.role === "photo";
    case "text": return set.role === "text";
    case "edit": return set.role === "composition";
    case "light": return set.role === "light";
    default: return category === "role:" + set.role;
  }
}

function SetShowcaseCard({ overview, set, expanded, onToggle }: {
  overview: Overview;
  set: SetView;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t, i18n: { language: overviewLanguage } } = useTranslation();
  const { total } = setSizes(set);
  const engine = useFamilies((s) => engineBytes(engineOf(overview, { set: set.id }, s.cards, s.components)));
  const cards = useCreate((s) => s.models);
  const setSection = useStore((s) => s.setSection);
  const cover = familyCoverUrl(set.families[0], set.id);
  const usableCard = cards.find((card) => !card.unavailable && set.families.includes(card.family));
  const roleKey = Object.hasOwn(ROLE_KEY, set.role) ? ROLE_KEY[set.role as keyof typeof ROLE_KEY] : null;
  const roleLabel = roleKey ? t(roleKey) : categoryLabel(set, overviewLanguage);
  const isLeader = set.recommended || set.role === "top" || set.role === "main";
  return (
    <article className={`fm-set-card${expanded ? " expanded" : ""}${set.complete ? " installed" : ""}`} data-set-card={set.id}>
      <div className="fm-set-cover">
        {cover
          ? <img src={cover} alt="" loading="lazy" draggable={false} />
          : <div className="fm-set-cover-ph" aria-hidden="true">{set.name}</div>}
        <div className="fm-set-badges">
          {set.recommended && (
            <span className="fm-badge accent"><Star size={12} aria-hidden="true" />{t("models.families.recommended")}</span>
          )}
          {!set.recommended && isLeader && roleLabel && (
            <span className="fm-badge">{roleLabel}</span>
          )}
          {!isLeader && roleLabel && (
            <span className="fm-badge">{roleLabel}</span>
          )}
          {set.complete && (
            <span className="fm-badge good"><Check size={12} aria-hidden="true" />{t("setup.installed")}</span>
          )}
        </div>
      </div>
      <div className="fm-set-body">
        <div className="fm-set-title-row">
          <b>{set.name}</b>
          <span className="fm-set-vram mono">{t("models.families.forGb", { gb: set.for_gb.from })}</span>
        </div>
        {roleKey && set.role_text && <p className="md-quiet fm-set-desc">{set.role_text}</p>}
        <div className="fm-set-meta">
          <StatusLine view={{ kind: "set", set }} />
          {total !== null && <span className="md-quiet mono">{fmtBytes(total)}</span>}
        </div>
        <div className="fm-set-acts">
          {!set.complete && set.missing.length > 0 && (
            <button type="button" className="md-btn main" onClick={() => useFamilies.getState().askSet(set.id)}>
              <Download size={14} />{t("models.families.installSet", { name: set.name, size: fmtBytes(set.missing_bytes + engine) })}
            </button>
          )}
          {set.complete && usableCard && (
            <button type="button" className="md-btn main" onClick={() => {
              useCreate.getState().set({ modelId: usableCard.id });
              askPromptFocus();
              setSection("create");
            }}>
              <Sparkles size={14} />{t("models.sets.openInCreate")}
            </button>
          )}
          <button type="button" className="md-btn" aria-expanded={expanded} onClick={onToggle}>
            <ChevronDown size={14} className={expanded ? "rotate-180 transition-transform" : "transition-transform"} aria-hidden="true" />
            {expanded ? t("models.sets.hideVariants") : t("models.sets.variantsCount", { count: set.families.length })}
          </button>
        </div>
      </div>
    </article>
  );
}

export default function FamilyBlock({ recommendedOnly = false, query = "" }: { recommendedOnly?: boolean; query?: string }) {
  const { t, i18n } = useTranslation();
  const overview = useFamilies((s) => s.overview);
  const phase = useFamilies((s) => s.phase);
  const problem = useFamilies((s) => s.problem);
  const refreshing = useFamilies((s) => s.refreshing);
  const catalogueBeforeRefresh = useFamilies((s) => s.catalogueBeforeRefresh);
  const refreshed = useFamilies((s) => s.refreshed);
  const checkingProgram = useUpdateCheck((s) => s.checking);
  const [picked, setPicked] = useState<string | null>(null);
  const [category, setCategory] = useState<SetCategory>("all");
  const [fitsOnly, setFitsOnly] = useState(false);
  useEffect(() => { void useFamilies.getState().load(); }, []);
  const failure = problem ? <Failure row view={problem} onRetry={() => { void useFamilies.getState().load(); }} /> : null;
  if (phase === "failed" && failure) return failure;
  if (!overview) return <div className="md-rowline" role="status">{t("models.loading")}</div>;
  if (overview.sets.length === 0) return <p className="md-quiet">{t("models.families.none")}</p>;
  const reco = overview.sets.find((one) => one.id === overview.recommended_set) ?? null;
  const singleMode = overview.sets.length === 1;
  const categories: { id: string; label: string }[] = SET_CATEGORIES.map((item) => ({ id: item.id, label: t(item.key) }));
  for (const set of overview.sets) {
    if (!categories.some((item) => item.id !== "all" && matchesCategory(set, item.id))) {
      categories.push({ id: "role:" + set.role, label: categoryLabel(set, i18n.language) });
    }
  }
  const selected = categories.some((item) => item.id === category) ? category : "all";
  const visibleSets = overview.sets.filter((one) => {
    if (!singleMode && !matchesCategory(one, selected)) return false;
    const label = categories.find((item) => item.id !== "all" && matchesCategory(one, item.id))?.label ?? "";
    if (!matchesCatalogue(one, membersOf(overview, one), query, label)) return false;
    if (fitsOnly && one.fit === "does_not_fit") return false;
    return true;
  });
  const activeSet = singleMode
    ? visibleSets[0]
    : (picked ? visibleSets.find((one) => one.id === picked) ?? null : null);
  const { lead, tail, warn } = catalogueLine(catalogueBeforeRefresh ?? overview, refreshed, new Date(), i18n.language);
  return (
    <section className="fm-block" aria-label={t("models.families.title")}>
      {failure}
      <div className="fm-catalogue-head">
        <div className="fm-row fm-catalogue-heading">
          <span className="md-kick">{t(recommendedOnly ? "models.recommended" : "models.families.title")}</span>
          <span className="md-quiet fm-space">{overview.free_bytes === null ? t("models.families.spaceUnknown", { used: fmtBytes(overview.on_disk_bytes) }) : t("models.families.space", { used: fmtBytes(overview.on_disk_bytes), free: fmtBytes(overview.free_bytes) })}</span>
        </div>
        <p className="md-quiet fm-catalogue-line" role="status">
          {t(lead.key, { ...lead.args })}{tail && <> · {t(tail.key, { ...tail.args })}</>}
        </p>
        <button type="button" className="md-btn" disabled={refreshing || overview.offline} onClick={() => { void useFamilies.getState().refresh(); }}>
          <RefreshCw size={14} aria-hidden="true" className={refreshing ? "animate-spin" : ""} />{t("models.families.refresh")}
        </button>
      </div>
      {warn && (
        <div className="fm-row">
          <p className="md-quiet md-status-text" role="status">
            <StatusIcon tone="warn" />{t(warn === "newer" ? "models.families.refusedNewer" : "models.families.refusedNotKept")}
          </p>
          {warn === "newer" && (
            <button type="button" className="md-btn" disabled={checkingProgram} onClick={() => { void checkProgram().catch(shellChanged); }}>
              {t("models.families.checkProgram")}
            </button>
          )}
        </div>
      )}
      {singleMode && !activeSet && <p className="md-quiet">{t("models.sets.emptyFilter")}</p>}
      {!singleMode && (
        <>
          <div className="fm-filter-row">
            <div className="md-seg" role="group" aria-label={t("models.families.sets")}>
              {categories.map((item) => (
                <button key={item.id} type="button" className={selected === item.id ? "on" : ""} aria-pressed={selected === item.id} onClick={() => setCategory(item.id)}>
                  {item.label}
                </button>
              ))}
            </div>
            <button type="button" className={`md-pick${fitsOnly ? " on" : ""}`} aria-pressed={fitsOnly} onClick={() => setFitsOnly((was) => !was)}>
              {t("models.sets.fitsOnly")}
            </button>
          </div>
          {visibleSets.length === 0 ? (
            <p className="md-quiet">{t("models.sets.emptyFilter")}</p>
          ) : (
            <div className="fm-sets-grid">
              {visibleSets.map((set) => (
                <SetShowcaseCard key={set.id} overview={overview} set={set} expanded={picked === set.id}
                  onToggle={() => setPicked((was) => (was === set.id ? null : set.id))} />
              ))}
            </div>
          )}
        </>
      )}
      {activeSet && (
        <div className="fm-expanded-box">
          {!singleMode && <SetHead overview={overview} set={activeSet} />}
          {singleMode && reco && <SetHead overview={overview} set={activeSet} />}
          <div className="fm-cards">
            {membersOf(overview, activeSet).map((family) => <FamilyCard key={family.id} overview={overview} family={family} />)}
          </div>
        </div>
      )}
    </section>
  );
}
