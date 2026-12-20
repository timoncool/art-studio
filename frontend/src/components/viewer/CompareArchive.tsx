import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Images, Search } from "lucide-react";
import { art, type IndexedWork } from "../../lib/art";
import { useEscapeLayer } from "../../lib/escape";
import { WORKS_CHANGED, useChanged } from "../../lib/mcpBridge";
import PageBoundary from "../create/search/PageBoundary";
import { itemOfWork, type LightboxItem } from "./lightboxLogic";

type Props = {
  project: string | null;
  omit: ReadonlySet<string>;
  blur: boolean;
  empty: boolean;
  selected?: string;
  onPick: (item: LightboxItem) => void;
};

type Page = { rows: IndexedWork[]; next: number | null; busy: boolean; failed: boolean };
const initial: Page = { rows: [], next: null, busy: true, failed: false };

// Isolate comparison browsing from the main gallery's filters, paging and selection.
function Results({ project, omit, blur, selected, onPick, words }: Props & { words: string }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(initial);
  const [request, setRequest] = useState<{ before?: number }>({});
  useChanged(WORKS_CHANGED, () => {
    setPage(initial);
    setRequest({});
  });
  useEffect(() => {
    let alive = true;
    const read = async () => {
      const { before } = request;
      try {
        // Default /works order is n DESC. Do not order same-second works by UUID.
        const answer = await art.works({
          limit: 36, disliked: false, ...(project && { project }),
          ...(words && { q: words }), ...(before !== undefined && { before }),
        });
        if (!alive) return;
        setPage(previous => {
          const all = new Map(previous.rows.map(row => [row.id, row]));
          for (const row of answer.works) {
            if (!row.disliked && (!project || row.project === project)) all.set(row.id, row);
          }
          const next = before !== undefined && answer.next !== null && answer.next >= before ? null : answer.next;
          return { rows: [...all.values()].sort((a, b) => b.n - a.n), next, busy: false, failed: false };
        });
      } catch {
        if (alive) setPage(previous => ({ ...previous, busy: false, failed: true }));
      }
    };
    const timer = words && request.before === undefined ? window.setTimeout(() => void read(), 220) : null;
    if (timer === null) void read();
    return () => {
      alive = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [project, words, request]);
  const visible = page.rows.filter(row => !omit.has(row.id));
  const more = () => {
    setPage(previous => ({ ...previous, busy: true, failed: false }));
    setRequest({ before: page.next ?? undefined });
  };
  return (
    <div className="lx-archive-results" aria-busy={page.busy}>
      {visible.map((row, index) => {
        const concealed = blur && (row.detector_level ?? 0) >= 2;
        const label = concealed ? t("viewer.goTo", { n: index + 1, total: visible.length })
          : row.prompt.trim() || row.model;
        return (
          <button type="button" className="lx-archive-tile" key={row.id} title={label}
            aria-label={label} aria-pressed={selected === row.id} onClick={() => onPick(itemOfWork(row))}>
            <img src={art.thumbUrl(row.id, 192)} loading="lazy" alt="" draggable={false} data-blurred={concealed || undefined} />
          </button>
        );
      })}
      {page.busy && <span role="status">{t("create.search.searching")}</span>}
      {page.failed && <span role="alert">{t("library.readFailed")}</span>}
      {!page.busy && !page.failed && visible.length === 0 && page.next === null &&
        <span role="status">{t("create.search.noneFiltered")}</span>}
      {page.next !== null && !page.busy && !page.failed && typeof IntersectionObserver !== "undefined"
        ? <PageBoundary key={page.next} load={more} />
        : (page.failed || (page.next !== null && typeof IntersectionObserver === "undefined")) && <button type="button" className="cr-chip" disabled={page.busy} onClick={more}>
        {t(page.failed ? "create.search.retry" : "create.search.showMore")}
      </button>}
    </div>
  );
}

export default function CompareArchive(props: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [terms, setTerms] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const shown = open || props.empty;
  useEffect(() => {
    if (open) panel.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open || props.empty) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !trigger.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
    };
  }, [open, props.empty]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  useEscapeLayer(close, shown && !props.empty, false, panel);
  return <>
    <button className="lx-btn lx-archive-trigger" type="button" ref={trigger} aria-expanded={shown}
      aria-controls={shown ? id : undefined} aria-label={t("viewer.compare.archive")} title={t("viewer.compare.archive")}
      onClick={() => {
        if (props.empty) panel.current?.querySelector("input")?.focus();
        else setOpen(!open);
      }}>
      <Images size={18} /><span>{t("viewer.compare.archive")}</span>
    </button>
    {shown && <div ref={panel} className="lx-archive" role="group" aria-label={t("viewer.compare.archive")} id={id}>
      <label>
        <Search size={16} aria-hidden />
        <input type="search" className="cr-input" value={terms} onChange={event => setTerms(event.currentTarget.value)}
          placeholder={t("viewer.compare.search")} aria-label={t("viewer.compare.search")} />
      </label>
      <Results {...props} key={terms.trim()} words={terms.trim()} onPick={item => { props.onPick(item); close(); }} />
    </div>}
  </>;
}
