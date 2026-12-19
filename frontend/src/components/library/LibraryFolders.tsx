import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, FolderOpen } from "lucide-react";
import { art, type WorkSummary, type WorksPage } from "../../lib/art";
import { buildFolders, type ConceptFolder } from "./foldersLogic";

const PAGE_LIMIT = 200;
const MAX_WORKS = 2000;

async function fetchAllWorks(): Promise<WorkSummary[]> {
  const all: WorkSummary[] = [];
  let before: number | null = null;
  while (all.length < MAX_WORKS) {
    const url = before === null ? `/works?limit=${PAGE_LIMIT}` : `/works?limit=${PAGE_LIMIT}&before=${before}`;
    const answer = await fetch(url);
    if (!answer.ok) throw new Error(String(answer.status));
    const page = await answer.json() as WorksPage;
    all.push(...page.works);
    if (page.next === null || page.next === undefined) break;
    before = page.next;
  }
  return all;
}

type Props = {
  blurMature: boolean;
  thumbWidth: number;
  onOpenWork: (id: string, works: WorkSummary[], button: HTMLButtonElement) => void;
};

export default function LibraryFolders({ blurMature, thumbWidth, onOpenWork }: Props) {
  const { t, i18n } = useTranslation();
  const [state, setState] = useState<{ phase: "loading" } | { phase: "ready"; works: WorkSummary[] } | { phase: "failed" }>({ phase: "loading" });
  const [reload, setReload] = useState(0);
  const [opened, setOpened] = useState<ConceptFolder | null>(null);
  const months = useMemo(() => new Intl.DateTimeFormat(i18n.language, { month: "long", year: "numeric" }), [i18n.language]);
  const days = useMemo(() => new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "long" }), [i18n.language]);
  const number = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);

  useEffect(() => {
    let alive = true;
    fetchAllWorks()
      .then((works) => { if (alive) setState({ phase: "ready", works }); })
      .catch(() => { if (alive) setState({ phase: "failed" }); });
    return () => { alive = false; };
  }, [reload]);

  const folders = useMemo(
    () => (state.phase === "ready" ? buildFolders(state.works, t("library.folders.untitled")) : []),
    [state, t],
  );

  if (state.phase === "loading") return <p className="cr-note" role="status">{t("library.folders.loading")}</p>;
  if (state.phase === "failed") {
    return <div className="cr-note bad" role="alert">
      <p>{t("library.folders.failed")}</p>
      <button type="button" className="cr-chip cr-small" onClick={() => { setState({ phase: "loading" }); setReload((value) => value + 1); }}>
        {t("create.search.retry")}
      </button>
    </div>;
  }
  if (folders.length === 0) return <p className="cr-note">{t("library.folders.empty")}</p>;

  if (opened) {
    return (
      <section className="lb-folders" aria-label={opened.name}>
        <div className="lb-folders-head">
          <button type="button" className="cr-chip cr-small" onClick={() => setOpened(null)}>
            <ArrowLeft size={14} aria-hidden="true" />{t("library.folders.back")}
          </button>
          <h2 className="lb-folders-title">{opened.name}</h2>
          <span className="cr-note">{t("library.folders.count", { n: number.format(opened.works.length) })}</span>
        </div>
        <div className="lb-folder-works">
          {opened.works.map((work) => {
            const level = work.detector_level;
            const levelName = level === 3 ? "explicit" : level === 2 ? "mature" : level === 1 ? "sensitive" : level === 0 ? "safe" : null;
            const blurred = blurMature && level !== undefined && level >= 2;
            return (
              <button key={work.id} type="button" className="lb-folder-work" data-blurred={blurred ? "true" : undefined}
                title={work.prompt} onClick={(event) => onOpenWork(work.id, opened.works, event.currentTarget)}>
                <img src={art.thumbUrl(work.id, thumbWidth)} alt="" loading="lazy" />
                {levelName && <span className={`lb-detector-badge lb-detector-${levelName}`}>{t((`detector.${levelName}`) as "detector.safe")}</span>}
              </button>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <section className="lb-folders" aria-label={t("library.folders.tab")}>
      <div className="lb-folder-list">
        {folders.map((folder, index) => {
          const previous = index > 0 ? folders[index - 1].date : null;
          const heading = previous === folder.date
            ? null
            : months.format(new Date(`${folder.date}T12:00:00`)) + " · " + days.format(new Date(`${folder.date}T12:00:00`));
          return (
            <div key={folder.key} className="lb-folder-item">
              {heading && <div className="lb-date-head" role="presentation">{heading}</div>}
              <button type="button" className="lb-folder-card" onClick={() => setOpened(folder)}>
                <span className="lb-folder-covers">
                  {folder.covers.slice(0, 4).map((id, index) => (
                    <img key={id} src={art.thumbUrl(id, thumbWidth)} alt="" loading="lazy" data-first={index === 0 ? "true" : undefined} />
                  ))}
                </span>
                <span className="lb-folder-meta">
                  <FolderOpen size={16} aria-hidden="true" />
                  <span className="lb-folder-name">{folder.name}</span>
                  <span className="cr-note">{t("library.folders.count", { n: number.format(folder.works.length) })}</span>
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
