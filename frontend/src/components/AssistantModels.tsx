import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Eye, Loader2, RefreshCw, Search, Wrench } from "lucide-react";
import type { RouterChatModel } from "../lib/assistant";
import { groupedModels, knownPrice, recommendModel, type Catalog, type Filter, type Order } from "./assistantCatalogue";
import { dropdownStyle, useAssistantDropdown } from "./useAssistantDropdown";

function ModelSummary({ model, recommended }: { model: RouterChatModel; recommended: boolean }) {
  const { t, i18n } = useTranslation();
  const amount = (price: number | null) => knownPrice(price)
    ? "$" + price.toLocaleString(i18n.language, { maximumSignificantDigits: 5 })
    : "—";
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1 text-left">
      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs font-medium">
        {model.rank != null && model.rank > 0 && <span className="mono text-[var(--color-muted)]"
          aria-label={t("assistant.router.popular") + " " + model.rank}>#{model.rank}</span>}
        <span className="min-w-0 break-words">{model.name}</span>
        {recommended && <span className="text-[11px] text-[var(--color-accent)]">{t("assistant.router.recommended")}</span>}
      </span>
      <span className="text-[11px] tabular-nums">{t("assistant.router.rates", {
        input: amount(model.input_per_million), output: amount(model.output_per_million),
      })}</span>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[var(--color-muted)]">
        <span>{t("assistant.router.context", { size: model.context_length.toLocaleString(i18n.language) })}</span>
        <span className="inline-flex items-center gap-1">{model.vision && <Eye size={12} aria-hidden />}
          {t(model.vision ? "assistant.sharedVisionBadge" : "assistant.sharedTextBadge")}
        </span>
        {model.tools && <span className="inline-flex items-center gap-1"><Wrench size={12} aria-hidden />{t("assistant.router.tools")}</span>}
      </span>
    </span>
  );
}

type Props = {
  model?: RouterChatModel;
  data?: Catalog;
  disabled: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  attached: boolean;
  reload: () => void;
  choose: (model: RouterChatModel) => void;
  note: string | null;
};

export function AssistantModels({ model, data, disabled, open, setOpen, attached, reload, choose, note }: Props) {
  const { t } = useTranslation();
  const { root: dropdownRoot, trigger: dropdownTrigger, list: dropdownList, id: dropdownId, navigate: dropdownNavigate } = useAssistantDropdown(open, setOpen);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>(attached ? "vision" : "all");
  const [order, setOrder] = useState<Order>("popular");
  const groups = useMemo(() => groupedModels(data?.models ?? [], query, filter, order), [data, query, filter, order]);
  const recommended = useMemo(() => recommendModel(data?.models ?? [], attached), [data, attached]);
  const state = !data ? <span role="status" className="inline-flex items-center gap-1"><Loader2 size={14} className="motion-safe:animate-spin" />{t("assistant.router.loading")}</span>
    : data.error || !data.models.length ? (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-xs">
        {t(data.error === "restart" ? "assistant.router.restart" : data.error === "offline" ? "assistant.router.offline" : data.error === "missing" ? "assistant.router.missing" : data.error ? "assistant.router.failed" : "assistant.router.empty")}
        <button type="button" className="cr-chip" onClick={reload}>{t("create.prompt.retry")}</button>
      </div>
    ) : null;
  const toggle = () => {
    setQuery("");
    setFilter(attached ? "vision" : "all");
    setOpen(!open);
  };
  return <div ref={dropdownRoot} className="relative min-w-0">
    <button ref={dropdownTrigger} type="button" className="flex w-full items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-xs hover:border-[var(--color-accent)]"
      aria-expanded={open} aria-controls={open ? dropdownId : undefined} data-router-picker disabled={disabled}
      onClick={toggle} onKeyDown={e => { if (e.key === "ArrowDown" && !open) { e.preventDefault(); toggle(); } }}>
      {model ? <ModelSummary model={model} recommended={model.id === recommended?.id} /> : <span className="flex-1 text-left">{t("assistant.router.choose")}</span>}
      <ChevronDown size={14} className={open ? "rotate-180" : ""} aria-hidden />
    </button>
    {!open && state}
    {open && <div ref={dropdownList} id={dropdownId} role="group" aria-label={t("assistant.router.choose")} data-router-list
      onKeyDown={dropdownNavigate} className={dropdownStyle}>
      <div className="flex flex-col gap-1.5 p-1">
        <div className="flex items-center gap-1">
          <label className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2 focus-within:border-[var(--color-accent)]">
            <Search size={14} aria-hidden />
            <input type="search" className="min-w-0 flex-1 bg-transparent py-1.5 text-xs outline-none" value={query}
              aria-label={t("assistant.router.search")} placeholder={t("assistant.router.search")} onChange={e => setQuery(e.target.value)} />
          </label>
          <button type="button" className="cr-icon" aria-disabled={!data || disabled} aria-label={t("assistant.router.reload")} onClick={() => { if (data && !disabled) reload(); }}><RefreshCw size={15} /></button>
        </div>
        <div className="flex flex-wrap items-center gap-1">{(["all", "vision", "text"] as const).map(id => (
          <button key={id} type="button" aria-pressed={id === filter} className={`cr-chip${id === filter ? " on" : ""}`}
            onClick={() => setFilter(id)}>{t(id === "all" ? "assistant.router.all" : id === "vision" ? "assistant.sharedVisionBadge" : "assistant.sharedTextBadge")}</button>
        ))}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <select className="max-w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] p-1 text-xs"
            value={order} aria-label={t("assistant.router.sort")} onChange={e => setOrder(e.target.value as Order)}>
            <option value="popular">{t("assistant.router.popular")}</option>
            <option value="price">{t("assistant.router.price")}</option>
            <option value="provider">{t("assistant.router.provider")}</option>
          </select>
        {data?.models.some(m => m.rank != null && m.rank > 0) &&
          <p className="ml-auto text-[10px] text-[var(--color-muted)]">
            <a href="https://openrouter.ai/rankings" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">{t("assistant.router.rankSource")}</a>
            {data.rankings_as_of && <> · <time dateTime={data.rankings_as_of}>{data.rankings_as_of.slice(0, 10)}</time></>}
          </p>}
          <span className="sr-only">{t("assistant.router.notice")}</span>
        </div>
        <p className="text-[11px] text-[var(--color-muted)]" title={t("assistant.router.notice")}>{t("assistant.router.cloud")}</p>
        {note && <p className="text-xs text-[var(--color-warn)]" role="alert">{note}</p>}
        {state ?? (groups.length === 0 ? <p role="status" className="text-xs">{t("assistant.router.noMatches")}</p> :
          <div key={query + filter + order}>
            {groups.map(([provider, models]) => <section key={provider} aria-label={provider || undefined}>
              {provider && <h3 className="sticky top-0 bg-[var(--color-surface)] px-2 py-1.5 text-xs font-semibold text-[var(--color-muted)]">{provider}</h3>}
              {models.map(row => <button key={row.id} type="button" data-chat-model={row.id} disabled={disabled}
                aria-pressed={row.id === model?.id} onClick={() => choose(row)}
                className="flex w-full scroll-mt-9 items-center gap-1 rounded-md border border-transparent px-2 py-1.5 hover:bg-[var(--color-surface-2)] focus-visible:border-[var(--color-accent)] aria-pressed:border-[var(--color-accent)]">
                <ModelSummary model={row} recommended={row.id === recommended?.id} />
                {row.id === model?.id && <Check size={15} aria-hidden />}
              </button>)}
            </section>)}
          </div>)}
      </div>
    </div>}
  </div>;
}
