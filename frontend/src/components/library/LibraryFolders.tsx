import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, FolderOpen } from "lucide-react";
import { art, type WorkSummary } from "../../lib/art";
import { getOutputFolder } from "../../lib/outputFolder";
import { buildFolders, conceptText, diskFolders } from "./foldersLogic";

type Props = {
  works: WorkSummary[];
  partial?: boolean;
  blankLibrary?: boolean;
  listDisk?: boolean;
  blurMature: boolean;
  thumbWidth: number;
  onOpenWork: (id: string, works: WorkSummary[], button: HTMLButtonElement) => void;
};

export default function LibraryFolders({ works, blurMature, thumbWidth, onOpenWork, partial, blankLibrary, listDisk }: Props) {
  const { t, i18n } = useTranslation();
  const [anchor, setAnchor] = useState<string | null>(null);
  const days = useMemo(() => new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "long", year: "numeric" }), [i18n.language]);
  const number = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);
  const [disk, setDisk] = useState(() => getOutputFolder() !== undefined);
  const [names, setNames] = useState<string[]>([]);
  const enumerate = disk && listDisk;
  useEffect(() => {
    if (!enumerate) return;
    let live = true;
    void art.workFolders().then(({ folders }) => {
      if (live) setNames(folders);
    }).catch(() => {
      // Indexed results remain usable if the disk inventory is unavailable.
      if (live) setNames([]);
    });
    return () => { live = false; };
  }, [enumerate]);
  const folders = useMemo(() => disk ? diskFolders(works, t("library.folders.unfiled"), enumerate ? names : undefined)
    : buildFolders(works, t("library.folders.untitled")), [works, t, disk, enumerate, names]);
  const count = (size: number) => t(partial ? "library.folders.partial" : "library.folders.count", { n: number.format(size) });
  const opened = anchor && folders.find((folder) => disk ? folder.key === anchor : folder.works.some((work) => work.id === anchor));
  const back = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const opener = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (anchor) back.current?.focus();
    else if (opener.current) {
      Array.from(list.current?.querySelectorAll<HTMLButtonElement>(".lb-folder-card") ?? [])
        .find(card => card.dataset.folder === opener.current)?.focus();
      opener.current = null;
    }
  }, [anchor]);
  if (anchor && !opened) setAnchor(null);

  if (opened) {
    return (
      <section className="lb-folders" aria-label={opened.name}>
        <div className="lb-folders-head">
          <button type="button" ref={back} className="cr-chip cr-small" onClick={() => {
            opener.current = opened.key;
            setAnchor(null);
          }}>
            <ArrowLeft size={14} aria-hidden="true" />{t("library.folders.back")}
          </button>
          <h2 className="lb-folders-title">{opened.name}</h2>
          <span className="cr-note">{count(opened.works.length)}</span>
        </div>
        {!opened.works.length && <p className="cr-note">{t(partial ? "library.folders.loading" : "library.folders.emptyFolder")}</p>}
        <div className="lb-folder-works">
          {opened.works.map((work) => {
            const title = conceptText(work.prompt) || opened.name;
            const level = work.detector_level;
            const levelName = level === 3 ? "explicit" : level === 2 ? "mature" : level === 1 ? "sensitive" : null;
            const blurred = blurMature && level !== undefined && level >= 2;
            return (
              <button key={work.id} type="button" className="lb-folder-work" data-blurred={blurred ? "true" : undefined}
                aria-label={title} title={title} onClick={(event) => onOpenWork(work.id, opened.works, event.currentTarget)}>
                <img src={art.thumbUrl(work.id, thumbWidth)} alt="" loading="lazy" />
                {levelName && <span className={`lb-detector-badge lb-detector-${levelName}`}>{t((`detector.${levelName}`) as const)}</span>}
              </button>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <section className="lb-folders" aria-label={t("library.folders.tab")}>
      <div className="cr-seg mb-2" role="group" aria-label={t("library.folders.grouping")}>
        <button type="button" aria-pressed={!disk} className={disk ? "" : "on"} onClick={() => setDisk(false)}>
          {t("library.folders.topics")}
        </button>
        <button type="button" aria-pressed={disk} className={disk ? "on" : ""} onClick={() => setDisk(true)}>
          {t("library.folders.disk")}
        </button>
      </div>
      {blankLibrary && folders.length === 0 && <p className="cr-note">{t("library.folders.empty")}</p>}
      <div ref={list} className="lb-folder-list">
        {folders.map((folder, index) => {
          const previous = index > 0 ? folders[index - 1].date : null;
          const heading = disk || previous === folder.date
            ? null
            : days.format(new Date(`${folder.date}T12:00:00`));
          return (
            <div key={folder.key} className="lb-folder-item">
              {heading && <div className="lb-date-head" role="presentation">{heading}</div>}
              <button type="button" className="lb-folder-card" data-folder={folder.key} onClick={() => {
                opener.current = folder.key;
                setAnchor(disk ? folder.key : folder.works[0].id);
              }}>
                <span className="lb-folder-covers">
                  {folder.works.slice(0, 4).map(({ id, detector_level }, index) => (
                    <img key={id} data-blurred={blurMature && detector_level !== undefined && detector_level >= 2 ? "true" : undefined} src={art.thumbUrl(id, thumbWidth)} alt="" loading="lazy" data-first={index === 0 ? "true" : undefined} />
                  ))}
                </span>
                <span className="lb-folder-meta">
                  <FolderOpen size={16} aria-hidden="true" />
                  <span className="lb-folder-name">{folder.name}</span>
                  <span className="cr-note">{count(folder.works.length)}</span>
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
