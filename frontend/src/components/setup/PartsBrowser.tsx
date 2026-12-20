import { useState, type ReactNode } from "react";
import { ChevronRight, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SetupComponent } from "../../lib/api";
import type { PartInfo } from "./hardwareComponents";

const groups = ["encoder", "decoder", "lora", "adapters", "tools", "runtime", "other"] as const;
type Group = typeof groups[number];

function groupFor(id: string, role?: string): Group {
  if (role === "text_encoder" || id.startsWith("image-encoder-")) return "encoder";
  if (role === "vae" || role === "preview_decoder" || /^image-(vae|tae)-/.test(id)) return "decoder";
  if (role === "lora" || id.startsWith("image-lora-")) return "lora";
  if (role === "projector" || role === "connector" || /^image-(projector|tokenizer|connector)-/.test(id)) return "adapters";
  if (id.startsWith("detector-")) return "tools";
  if (id.endsWith("-runtime")) return "runtime";
  return "other";
}

const normalize = (s: string) => s.toLowerCase().replace(/[_. -]+/g, "");

export default function PartsBrowser({ items, info, renderRow, pending }: {
  pending?: boolean;
  items: SetupComponent[]; info?: Map<string, PartInfo>; renderRow: (item: SetupComponent) => ReactNode;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [expanded, setExpanded] = useState<Partial<Record<Group, boolean>>>({});
  const words = query.trim().split(/\s+/).map(normalize).filter(Boolean);
  const label = (id: Group) => id === "lora" ? "LoRA" : t(`partsBrowser.${id}`);
  const matches = new Map<Group, SetupComponent[]>();
  for (const item of items) {
    if (filter !== "all" && item.installed !== (filter === "installed")) continue;
    const meta = info?.get(item.id);
    const group = groupFor(item.id, meta?.role);
    if (words.length) {
      const fields = [label(group), item.id, item.name, item.purpose, ...Array.from(meta?.names ?? [])];
      const text = normalize(fields.filter(Boolean).join(" / "));
      if (!words.every(word => text.includes(word))) continue;
    }
    if (!matches.has(group)) matches.set(group, []);
    matches.get(group)!.push(item);
  }

  return <section className="space-y-2" aria-label={t("partsBrowser.title")}>
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex flex-1 min-w-36 items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 focus-within:border-[var(--color-accent)]">
        <Search size={14} aria-hidden="true" className="shrink-0 text-[var(--color-muted)]" />
        <input type="search" value={query} onChange={e => setQuery(e.target.value)}
          className="min-w-0 flex-1 bg-transparent py-2 text-xs outline-none"
          aria-label={t("partsBrowser.search")} placeholder={t("partsBrowser.search")} />
      </label>
      <select className="cr-input !w-auto !text-xs" aria-label={t("partsBrowser.title")} value={filter} onChange={e => setFilter(e.target.value)}>
        {(["all", "installed", "missing"] as const).map(f => <option key={f} value={f}>{t(`partsBrowser.${f}`)}</option>)}
      </select>
    </div>
    {!matches.size && <p role="status" className="text-xs text-[var(--color-muted)]">{t(pending ? "models.loading" : "partsBrowser.empty")}</p>}
    {groups.map(group => {
      const rows = matches.get(group);
      if (!rows) return null;
      const count = rows.filter(c => c.installed).length;
      const searching = words.length > 0;
      return <details key={group} className="group rounded-lg border border-[var(--color-border)]"
        open={searching || !!expanded[group]}
        onToggle={event => {
          const open = event.currentTarget.open;
          if (!searching) setExpanded(old => old[group] === open ? old : { ...old, [group]: open });
        }}>
        <summary className="flex cursor-pointer items-center gap-2 py-2.5 px-2.5 text-xs font-medium hover:text-[var(--color-accent)]">
          <ChevronRight size={14} aria-hidden="true" className="group-open:rotate-90" />
          <span className="flex-1">{label(group)}</span>
          <span className="text-[11px] tabular-nums text-[var(--color-muted)]">
            {filter === "all" ? `${t("partsBrowser.installed")} · ${count} / ${rows.length}` : rows.length}
          </span>
        </summary>
        <div className="divide-y divide-[var(--color-border)] border-t border-[var(--color-border)]">{rows.map(renderRow)}</div>
      </details>;
    })}
  </section>;
}
