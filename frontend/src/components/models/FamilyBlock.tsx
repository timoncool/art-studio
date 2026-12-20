import type { ParseKeys } from "i18next";
import { useEffect, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, ChevronRight, Download, ExternalLink, RefreshCw, SlidersHorizontal, Sparkles, Star } from "lucide-react";
import { named } from "../../lib/a11y";
import { fmtBytes, fmtMemory } from "../../lib/format";
import { familyCoverUrl } from "../../lib/familyCovers";
import { api } from "../../lib/api";
import type { ModelInstall } from "../create/useModelInstall";
import ComponentActions from "../setup/ComponentActions";
import DownloadConfirm from "../DownloadConfirm";
import { allVersionFiles, baseGroups, hasLocalWeights, partialQuant, type BaseGroup } from "./baseCatalog";
import { setSizes, type PartFile, type FamilyView, type Overview, type SelectionRow, type SetView, type Variant } from "../../lib/families";
import { checkProgram, shellChanged, useUpdateCheck } from "../../lib/shell";
import { askPromptFocus } from "../create/promptFocus";
import { categoryLabel, matchesCatalogue } from "./catalogueSearch";
import { applySettings, supportsPreset } from "./applySettings";
import { catalogueLine, chosenVariant, engineBytes, engineNeed, engineOf, fitOf, formatText, leastGb, quantMark, requiredCount, slotChoices, statusOf, usableCard, wantedOf, type StatusView } from "./familiesLogic";
import { downloadBase, restrictedAccess, useFamilies } from "./familiesStore";
import { PartsList } from "./FamilyBits";
import Failure from "./Failure";
import StatusLine, { StatusIcon, StatusReason } from "./StatusLine";
import ModelEditions, { Community, ModelFacts } from "./ModelEditions";
import { groupEdition, newestFirst, publicationDate } from "./editionIndex";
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

function Quants({ overview, family, taken, tools }: { tools?: FileTools; overview: Overview; family: FamilyView; taken: Variant | null }) {
  const { t } = useTranslation();
  return (
    <section className="fm-section" aria-label={t("models.families.quant")}>
      <div className="fm-row">
        <span className="md-kick">GGUF</span>
        {taken?.picked && <small className="md-quiet">{t("models.families.quantPicked")}</small>}
      </div>
      <div className="fm-quants" role="radiogroup" aria-label={t("models.families.quant")} onKeyDown={(event) => stepQuant(event, family)}>
        {family.variants.map((variant) => {
          const mark = quantMark(variant);
          const on = taken?.quant === variant.quant;
          const { exception } = statusOf({ ...fitOf(family, variant), compat: null });
          return (
            <button key={variant.quant} type="button" role="radio" aria-checked={on}
              title={exception ? t(exception.short) : undefined} tabIndex={on || (!taken && variant === family.variants[0]) ? 0 : -1} className={`md-pick${on ? " on" : ""}`}
              onClick={() => useFamilies.getState().chooseQuant(family.id, variant.quant)}>
              <b>{variant.quant}</b> <span className="mono">{fmtBytes(variant.bytes)}</span>
              {exception && <StatusIcon tone={exception.tone} />}
              {mark === "picked" && <Star size={13} {...named(t("models.families.quantPicked"))} />}
              {variant.installed && <Check size={14} {...named(t("setup.installed"))} />}
              {partialQuant(variant, tools?.install.status) && <span className="fm-qmark">{t("models.baseCatalog.partial")}</span>}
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

function Detail({ overview, status, tools }: { tools?: FileTools; overview: Overview; status: Extract<StatusView, { kind: "family" }> }) {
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
  const usable = wanted.exact && usableCard(family, cards);
  return (
    <div className="fm-detail">
      {gb !== null && <p className="fm-memory">{t("models.families.memory", { gb })}</p>}
      <StatusReason exception={quantException} />
      <section className="fm-section">
        <span className="md-kick">{t("models.families.parts")}</span>
        {tools ? <VersionFiles family={family} selected={wanted.files} tools={tools} /> : <PartsList files={wanted.files} />}
        {choices.map((choice) => (
          <p key={choice.slot} className="md-quiet">{choice.taken
            ? t("models.families.choices", { slot: choice.label, taken: choice.taken.name, others: choice.others.map((file) => file.name).join(", ") })
            : t("models.families.choicesNone", { slot: choice.label, others: choice.others.map((file) => file.name).join(", ") })}</p>
        ))}
        {!wanted.exact && <p className="md-quiet">{t("models.families.partsPending")}</p>}
        {!tools && wanted.exact && wanted.missing.length > 0 && (
          <div className="fm-row">
            {wanted.missing.map((file) => (
              <button key={file.id} type="button" className="cr-chip" onClick={() => void downloadBase({ family: family.id, only: [file.id] })}>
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
      {!tools && family.optional_files?.map((file) => (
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
        {!usable && !wanted.variant?.installed && <p className="md-quiet">{t("models.families.applyFirst", { name: family.name })}</p>}
      </div>
    </div>
  );
}

type FileTools = { install: ModelInstall; changed: () => void };

function VersionFiles({ family, selected, tools }: { family: FamilyView; selected: PartFile[]; tools: FileTools }) {
  const { t } = useTranslation();
  const [problem, setProblem] = useState("");
  const [ask, requestFile] = useState<string | null>(null);
  const { install, changed } = tools;
  const components = new Map(install.status?.components.map(component => [component.id, component]));
  const current = new Set(selected.map(file => file.id));
  const extras = family.optional_files ?? [];
  const optional = new Set(extras.map(file => file.id));
  const others = allVersionFiles(family).filter(file => !current.has(file.id) && !optional.has(file.id));
  const row = (file: PartFile) => {
    const component = components.get(file.id);
    return <li className="fm-file" key={file.id}>
      <span className="fm-file-name">{file.name}</span>
      <span className="md-quiet mono">
        {component?.installed || file.presence === "installed" ? <Check size={14} {...named(t("setup.installed"))} />
          : component?.bytesOnDisk ? fmtBytes(component.bytesOnDisk) + " / " : null}
        {fmtBytes(file.bytes)}
      </span>
      {component && <ComponentActions component={component} compact busy={install.downloading}
        onDownload={id => {
          // A missing part in the active plan gets the same licence and
          // free-space checks as its family. A re-download is a setup job.
          const planned = (selected === family.files && current.has(id)) || optional.has(id);
          if (component.installed || file.presence !== "missing") requestFile(id);
          else if (optional.has(id)) useFamilies.getState().askFamily(family.id, [id]);
          else if (planned) void downloadBase({ family: family.id, only: [id] }, install.reload);
          else if (restrictedAccess(family) || (install.status?.freeBytes != null && component.spaceNeeded > install.status.freeBytes)) requestFile(id);
          else void install.start([id]);
        }} onError={setProblem}
        onStatus={() => { setProblem(""); install.reload(); changed(); }} />}
      {!component && ((selected === family.files && current.has(file.id)) || optional.has(file.id)) && file.presence === "missing" && (
        <button type="button" className="md-btn" disabled={install.downloading} onClick={() => {
          if (optional.has(file.id)) useFamilies.getState().askFamily(family.id, [file.id]);
          else void downloadBase({ family: family.id, only: [file.id] }, install.reload);
        }}>
          <Download size={14} />{t("setup.downloadOne")}
        </button>
      )}
    </li>;
  };
  return <>
    {ask && install.status && components.has(ask) && <DownloadConfirm ids={[ask]} status={install.status}
      onCancel={() => requestFile(null)} onConfirm={() => {
        requestFile(null);
        if (!install.downloading) void install.start([ask]);
      }} />}
    {problem && <p className="md-quiet" role="alert">{problem}</p>}
    <ul className="fm-files">{selected.filter(file => !optional.has(file.id)).map(row)}</ul>
    {extras.length > 0 && <>
      <span className="md-kick">{t("create.parts.diagnosisOptional")}</span>
      <ul className="fm-files" aria-label={t("create.parts.diagnosisOptional")}>{extras.map(row)}</ul>
    </>}
    {others.length > 0 && <details>
      <summary>{t("models.baseCatalog.other")} · {others.length}</summary>
      <ul className="fm-files">{others.map(row)}</ul>
    </details>}
  </>;
}

function FamilyCard({ overview, family, tools }: { overview: Overview; family: FamilyView; tools?: FileTools }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState("");
  const chosen = useFamilies((s) => s.quants[family.id] ?? null);
  const engine = useFamilies((s) => engineBytes(engineNeed(family, s.cards, s.components)));
  const card = useFamilies((s) => usableCard(family, s.cards));
  const wanted = wantedOf(family, chosen);
  const status = { kind: "family", family, wanted } as const;
  const quant = wanted.variant;
  const starting = useFamilies((s) => s.starting);
  const needsFiles = engine > 0 || (wanted.missing.length > 0 && (!wanted.exact || !requiredCount(family).complete));
  const activateQuant = async (value: string) => {
    setSaving(true);
    setIssue("");
    try {
      await api.setSelection("quant." + family.id, value);
      if (tools) tools.changed();
      else await useFamilies.getState().load();
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <article className="fm-card" aria-label={family.name} data-family={family.id}>
      <header className="fm-head">
        <b>{family.name}</b>
        <StatusLine view={status} showReason={!open} />
      </header>
      {family.variants.length > 0 && <Quants overview={overview} family={family} taken={quant} tools={tools} />}
      <div className="fm-row">
        {needsFiles && (
          <button type="button" className="md-btn main" disabled={starting || tools?.install.downloading}
            onClick={() => void downloadBase({ family: family.id }, tools?.install.reload)}>
            <Download size={14} />{t(wanted.exact ? "models.baseCatalog.download" : "models.baseCatalog.downloadFrom",
              { quant: quant?.quant ?? family.name, size: fmtBytes(wanted.missingBytes + engine) })}
          </button>
        )}
        {quant?.installed && !quant.picked && !needsFiles ? (
          <button type="button" className="md-btn main" disabled={saving} onClick={() => void activateQuant(quant.quant)}>
            {t("models.baseCatalog.use", { quant: quant.quant })}
          </button>
        ) : card && !needsFiles && <button type="button" className="md-btn main" onClick={() => {
          if (applySettings(family)) askPromptFocus();
        }}>
          <Sparkles size={14} />{t("models.sets.openInCreate")}
        </button>}
        <button type="button" className="fm-open md-btn" aria-expanded={open}
          onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}{t("models.baseCatalog.details")}
        </button>
      </div>
      {issue && <p className="md-quiet" role="alert">{issue}</p>}
      {open && <Detail overview={overview} status={status} tools={tools} />}
    </article>
  );
}

function SetHead({ overview, set, tools }: { overview: Overview; set: SetView; tools?: FileTools }) {
  const { t } = useTranslation();
  const { total } = setSizes(set);
  const starting = useFamilies((s) => s.starting);
  const members = overview.families.filter((family) => set.families.includes(family.id));
  const readiness = members.length === set.families.length ? requiredCount(...members) : undefined;
  const engine = useFamilies((s) => engineBytes(engineOf(overview, { set: set.id }, s.cards, s.components)));
  return (
    <div className="fm-sethead">
      <div className="fm-row">
        <b>{set.name}</b>
        <StatusLine view={{ kind: "set", set, readiness }} />
        <span className="md-grow" />
        {!readiness?.complete && !set.complete && set.missing.length > 0 && (
          <button type="button" className="md-btn main" disabled={starting || tools?.install.downloading} onClick={() => void downloadBase({ set: set.id }, tools?.install.reload)}>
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

export default function FamilyBlock({ query = "", tools }: { query?: string; tools?: FileTools }) {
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
  const [communityId, setCommunityId] = useState<string | null>(null);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [onlyLocal, setOnlyLocal] = useState(false);
  useEffect(() => { void useFamilies.getState().load(); }, []);
  const failure = problem ? <Failure row view={problem} onRetry={() => { void useFamilies.getState().load(); }} /> : null;
  if (phase === "failed" && failure) return failure;
  if (!overview) return <div className="md-rowline" role="status">{t("models.loading")}</div>;
  const groups = baseGroups(overview).sort(newestFirst);
  if (!groups.length) return <p className="md-quiet">{t("models.families.none")}</p>;
  const categories: { id: string; label: string }[] = SET_CATEGORIES
    .filter(item => item.id === "all" || overview.sets.some(set => matchesCategory(set, item.id)))
    .map(item => ({ id: item.id, label: t(item.key) }));
  for (const set of overview.sets) {
    if (!categories.some((item) => item.id !== "all" && matchesCategory(set, item.id))) {
      categories.push({ id: "role:" + set.role, label: categoryLabel(set, i18n.language) });
    }
  }
  const selected = categories.some((item) => item.id === category) ? category : "all";
  const local = (family: FamilyView) => hasLocalWeights(family, tools?.install.status);
  const recommended = (group: BaseGroup) => group.sets.some(set => set.recommended || set.id === overview.recommended_set);
  const visible = groups.map(group => ({
    ...group,
    versions: group.versions.filter(version => {
      if (onlyLocal && !local(version)) return false;
      if (fitsOnly && (version.pick?.fit === "does_not_fit" && !version.variants.some(v => v.fit !== "does_not_fit"))) return false;
      const members = group.sets.filter(set => set.families.includes(version.id));
      const sets = members.length ? members : group.sets;
      if (!sets.length) return selected === "all" && matchesCatalogue({ ...group, role: "" }, [version], query, "");
      return sets.some(set => {
        if (!matchesCategory(set, selected)) return false;
        const label = categories.find(item => item.id !== "all" && matchesCategory(set, item.id))?.label ?? "";
        return matchesCatalogue(set, [version], query, group.name + " " + label);
      });
    }),
  })).filter(group => group.versions.length);
  const active = visible.find(group => group.id === picked) ?? visible.find(recommended) ?? visible[0];
  const bases = active?.versions.filter(v => !v.edition?.community) ?? [];
  const community = active?.versions.filter(v => v.edition?.community) ?? [];
  const version = bases.find(v => v.id === versionId) ?? bases.find(local) ?? bases[0];
  const chosen = community.find(v => v.id === communityId) ?? (!version ? community[0] : undefined);
  const parent = groups.find(g => g.id === active?.id)?.versions.find(v => !v.edition?.community);
  const { lead, tail, warn } = catalogueLine(catalogueBeforeRefresh ?? overview, refreshed, new Date(), i18n.language);
  return (
    <section className="fm-block" aria-label={t("models.baseCatalog.title")}>
      {failure}
      <div className="fm-catalogue-head">
        <div className="fm-row fm-catalogue-heading">
          <span className="md-kick">{t("models.baseCatalog.title")}</span>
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
      <div className="fm-filter-row">
        {categories.length > 1 && <div className="md-seg" role="group" aria-label={t("models.families.sets")}>
          {categories.map(item => <button key={item.id} type="button" className={selected === item.id ? "on" : ""}
            aria-pressed={selected === item.id} onClick={() => setCategory(item.id)}>{item.label}</button>)}
        </div>}
        <button type="button" className={fitsOnly ? "md-pick on" : "md-pick"} aria-pressed={fitsOnly} onClick={() => setFitsOnly(!fitsOnly)}>
          {t("models.sets.fitsOnly")}
        </button>
        <button type="button" className={onlyLocal ? "md-pick on" : "md-pick"} aria-pressed={onlyLocal} onClick={() => setOnlyLocal(!onlyLocal)}>
          {t("models.baseCatalog.local")}
        </button>
        {overview.vram_bytes > 0 && <span className="md-quiet mono">{t("models.baseCatalog.vram", { vram: fmtMemory(overview.vram_bytes) })}</span>}
      </div>
      {!active || (!version && !chosen) ? <p className="md-quiet">{t("models.sets.emptyFilter")}</p> :
        <div className="fm-browser">
          <div className="fm-families" role="group" aria-label={t("models.baseCatalog.family")}>
            {visible.map(group => {
              const cover = familyCoverUrl(group.versions[0].id, group.id);
              const installed = group.versions.some(one => requiredCount(one).complete);
              const partial = !installed && group.versions.some(local);
              const recommendedForCard = recommended(group);
              const info = groupEdition(group);
              const vram = group.sets.find(set => set.recommended)?.for_gb.from ?? group.sets[0]?.for_gb.from;
              return <button type="button" key={group.id} className="fm-family" data-set-card={group.id}
                aria-pressed={active.id === group.id} onClick={() => { setPicked(group.id); setVersionId(null); setCommunityId(null); }}>
                {cover && <img src={cover} alt="" loading="lazy" />}
                <span className="fm-family-name">
                  <b>{group.name}</b>
                  <small>{[info && publicationDate(info.published, i18n.language), info && info.billions.toLocaleString(i18n.language) + "B",
                    vram && t("models.families.forGb", { gb: vram })].filter(Boolean).join(" · ")}</small>
                </span>
                {recommendedForCard && <Star size={14} {...named(t("models.families.recommended"))} />}
                {installed ? <Check size={15} {...named(t("setup.installed"))} /> :
                  partial && <span className="md-quiet">{t("models.baseCatalog.partial")}</span>}
              </button>;
            })}
          </div>
          <div className="fm-selected" key={active.id}>
            {version && <>
            <ModelFacts info={version.edition} category={categories.find(item => item.id !== "all" && active.sets.some(set => matchesCategory(set, item.id)))?.label} />
            {bases.length > 1 && <div className="fm-row fm-versions" role="group" aria-label={t("models.baseCatalog.version")}>
              {bases.map(one => <button type="button" key={one.id} data-version={one.id}
                aria-pressed={one.id === version.id} className={one.id === version.id ? "md-pick on" : "md-pick"}
                onClick={() => { setVersionId(one.id); setCommunityId(null); }}>
                {one.name}
                {requiredCount(one).complete ? <Check size={14} {...named(t("setup.installed"))} /> : local(one) && <small>{t("models.baseCatalog.partial")}</small>}
              </button>)}
            </div>}
            <FamilyCard key={version.id} family={version} overview={overview} tools={tools} />
            <ModelEditions info={version.edition} />
            </>}
            <Community key={version?.id ?? active.id} base={version ?? parent} alternatives={community}
              selected={chosen?.id} choose={id => setCommunityId(id === chosen?.id ? null : id)}
              offline={overview.offline} installed={local} />
            {chosen && <>
              <FamilyCard key={chosen.id} family={chosen} overview={overview} tools={tools} />
              <ModelEditions info={chosen.edition} />
            </>}
            {active.sets.filter(set => set.families.length > 1 && !query.trim() && !onlyLocal && !fitsOnly).map(set => (
              <details key={set.id}>
                <summary>{t("models.families.sets")} · {set.name}</summary>
                <SetHead overview={overview} set={set} tools={tools} />
              </details>
            ))}
          </div>
        </div>}
    </section>
  );
}
