import { type CSSProperties, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Images, Loader2, Sparkles, Trash2 } from "lucide-react";
import { art, type WorkSummary } from "../../lib/art";
import { useChanged, WORKS_CHANGED } from "../../lib/mcpBridge";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { summaryOf } from "../create/feedLogic";
import { typedOf } from "../create/createLogic";
import { recallSections } from "../create/sections";
import FaultNote from "../create/prompt/FaultNote";
import { faultOf, type Fault } from "../create/prompt/faults";
import { useLibraryNav } from "./libraryNav";
import { GALLERY_SIZES, galleryThumbWidth, storedGalleryPreferences, storeGalleryPreferences, type GalleryPreferences } from "./galleryPreferences";
import { askPromptFocus } from "../create/promptFocus";
import Lightbox from "../viewer/Lightbox";
import { itemOfWork } from "../viewer/lightboxLogic";
import { repeatSettings } from "../viewer/repeat";
import "./library.css";

const PAGE = 60;

// Only the latest "use its prompt" press of any row may fill the form.
let recalls = 0;

type Viewing = { id: string; works: WorkSummary[]; awaitsFirstPage?: boolean };
type Library = { works: WorkSummary[]; next: number | null; viewing: Viewing | null };
type LoadState =
  | { phase: "loading"; before?: number }
  | { phase: "ready" }
  | { phase: "failed"; before?: number; fault: Fault };

function LibraryActions({ work, onGone }: { work: WorkSummary; onGone: (id: string) => void }) {
  const { t } = useTranslation();
  const setSection = useStore((s) => s.setSection);
  const [removing, setRemoving] = useState(false);
  const [removeFault, setRemoveFault] = useState<Fault | null>(null);
  const [recallFault, setRecallFault] = useState<Fault | null>(null);
  const again = () => {
    const mine = (recalls += 1);
    setRecallFault(null);
    const form = useCreate.getState();
    const open = () => {
      askPromptFocus();
      setSection("create");
    };
    if (work.task && form.tasks.some((task) => task.id === work.task)) {
      form.select(work.task);
      void form.recall(work.task);
      open();
      return;
    }
    art.work(work.id).then((found) => {
      if (mine !== recalls) return;
      useCreate.getState().set({ prompt: typedOf(found.recipe, found.prompt) });
      recallSections(found.recipe);
      if (work.task) useCreate.getState().select(work.task);
      open();
    }, (error: unknown) => {
      if (mine === recalls) setRecallFault(faultOf(error));
    });
  };
  const remove = () => {
    if (removing) return;
    setRemoving(true);
    setRemoveFault(null);
    art.deleteWork(work.id).then(() => onGone(work.id), (error: unknown) => {
      setRemoveFault(faultOf(error));
      setRemoving(false);
    });
  };
  return (
    <>
      {removeFault && <p className="lb-problem" role="alert">{t("create.feed.deleteFailed", { count: 1 })} <span className="mono">[{removeFault.code}]</span></p>}
      {recallFault && <FaultNote fault={recallFault} what={t("library.recallFailed", { detail: recallFault.detail })} why={t("prompts.fix.other")} action={{ label: t("create.prompt.retry"), run: again }} />}
      {work.prompt && <button type="button" className="lb-act" onClick={again}><Sparkles size={16} />{t("library.again")}</button>}
      <button type="button" className="lb-act" disabled={removing} onClick={remove}>
        {removing ? <Loader2 size={16} className="lb-spinner" /> : <Trash2 size={16} />}
        {t(removing ? "models.loading" : "library.delete")}
      </button>
    </>
  );
}

export default function LibraryScreen() {
  const { t, i18n } = useTranslation();
  const [preferences, setPreferences] = useState(storedGalleryPreferences);
  const number = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);
  const dimensionPrefix = useId();
  const thumbWidth = galleryThumbWidth(preferences.size, window.devicePixelRatio);
  const [{ works, next, viewing }, setLibrary] = useState<Library>({ works: [], next: null, viewing: null });
  const [loadState, setLoadState] = useState<LoadState>({ phase: "loading" });
  const pageRequest = useRef<Set<string> | null>(null);
  const screen = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const setSection = useStore((s) => s.setSection);
  const [askFault, setAskFault] = useState<{ id: string; fault: Fault } | null>(null);
  const openRequest = useRef(0);
  const request = useLibraryNav((s) => s.request);
  const viewingWorks = viewing?.works;
  const items = useMemo(() => viewingWorks ? viewingWorks.map(itemOfWork) : [], [viewingWorks]);
  const readWork = useCallback((id: string) => {
    const read = ++openRequest.current;
    art.work(id).then((found) => {
      if (read !== openRequest.current) return;
      setAskFault(null);
      setLibrary((library) => {
        const works = library.works.some((work) => work.id === id) ? library.works : [summaryOf(found), ...library.works];
        return { ...library, viewing: { id, works, awaitsFirstPage: library.works.length === 0 } };
      });
    }, (error: unknown) => {
      if (read === openRequest.current) setAskFault({ id, fault: faultOf(error) });
    });
  }, []);
  useEffect(() => {
    if (!request) return;
    const id = useLibraryNav.getState().take();
    if (id) readWork(id);
  }, [request, readWork]);
  const readPage = useCallback((before?: number) => {
    const removedDuringRead = new Set<string>();
    pageRequest.current = removedDuringRead;
    art.works({ limit: PAGE, before }).then((page) => {
      if (pageRequest.current !== removedDuringRead) return;
      pageRequest.current = null;
      const found = page.works.filter((work) => !removedDuringRead.has(work.id));
      setLibrary((library) => {
        const works = before === undefined ? found : [...library.works, ...found];
        const pending = library.viewing;
        const viewing = pending?.awaitsFirstPage ? {
          id: pending.id,
          works: [...pending.works.filter((one) => !works.some((work) => work.id === one.id)), ...works],
        } : pending;
        return { works, next: page.next, viewing };
      });
      setLoadState({ phase: "ready" });
    }, (error: unknown) => {
      if (pageRequest.current !== removedDuringRead) return;
      pageRequest.current = null;
      setLoadState({ phase: "failed", before, fault: faultOf(error) });
    });
  }, []);
  useEffect(() => { readPage(); }, [readPage]);
  const load = (before?: number) => {
    setLoadState({ phase: "loading", before });
    readPage(before);
  };
  const openWork = (id: string, button: HTMLButtonElement) => {
    openRequest.current += 1;
    opener.current = button;
    setAskFault(null);
    setLibrary((library) => ({ ...library, viewing: { id, works: library.works } }));
  };
  const selectWork = (id: string) => {
    setLibrary((library) => library.viewing ? { ...library, viewing: { ...library.viewing, id } } : library);
  };
  const close = useCallback(() => {
    openRequest.current += 1;
    setAskFault(null);
    setLibrary((library) => ({ ...library, viewing: null }));
  }, []);
  const gone = (id: string) => {
    pageRequest.current?.add(id);
    setLibrary(({ works, next, viewing }) => {
      const kept = works.filter((work) => work.id !== id);
      if (!viewing) return { works: kept, next, viewing };
      const index = viewing.works.findIndex((work) => work.id === id);
      const remaining = viewing.works.filter((work) => work.id !== id);
      const selected = viewing.id === id ? (remaining[index] ?? remaining[index - 1])?.id : viewing.id;
      return { works: kept, next, viewing: selected === undefined ? null : { ...viewing, id: selected, works: remaining } };
    });
  };
  useChanged(WORKS_CHANGED, (notice) => {
    if (notice?.deleted && notice.work) gone(notice.work);
    load();
  });
  useEffect(() => {
    if (viewing || !opener.current) return;
    const button = opener.current;
    opener.current = null;
    const target = button.isConnected ? button : screen.current?.querySelector<HTMLButtonElement>(".lb-tile") ?? screen.current;
    target?.focus();
  }, [viewing]);
  const changePreferences = (changed: GalleryPreferences) => {
    setPreferences(changed);
    storeGalleryPreferences(changed);
  };
  const empty = works.length === 0;
  const loadingMore = loadState.phase === "loading" && loadState.before !== undefined;
  const failedMore = loadState.phase === "failed" && loadState.before !== undefined;
  const readFeedback = askFault && <div className="lb-feedback">
    <p className="lb-problem" role="alert">{t("library.readFailed")} <span className="mono">[{askFault.fault.code}]</span></p>
    <button type="button" className="lb-act" onClick={() => readWork(askFault.id)}>{t("models.error.retry")}</button>
  </div>;

  return (
    <div className="lb-screen" ref={screen} tabIndex={-1}>
      <details className="lb-gallery-settings">
        <summary>{t("library.gallery.settings")}</summary>
        <div className="lb-gallery-fields">
          <label>
            {t("library.gallery.size")}
            <select value={preferences.size} onChange={(event) => {
              const size = GALLERY_SIZES.find((option) => option === Number(event.currentTarget.value));
              if (size !== undefined) changePreferences({ ...preferences, size });
            }}>
              {GALLERY_SIZES.map((size) => <option key={size} value={size}>{number.format(size)}</option>)}
            </select>
          </label>
          <label>
            {t("library.gallery.aspect")}
            <select value={preferences.aspect} onChange={(event) => {
              const aspect = event.currentTarget.value;
              if (aspect === "square" || aspect === "natural") changePreferences({ ...preferences, aspect });
            }}>
              <option value="square">{t("library.gallery.square")}</option>
              <option value="natural">{t("library.gallery.natural")}</option>
            </select>
          </label>
        </div>
      </details>
      {!empty && <div className="lb-grid" data-aspect={preferences.aspect} style={{ "--lb-tile-size": `${preferences.size}px` } as CSSProperties}>
        {works.map((work) => {
          const dimensionId = `${dimensionPrefix}-${encodeURIComponent(work.id)}`;
          return (
            <button key={work.id} type="button" className="lb-tile" title={work.prompt} aria-label={work.prompt || t("library.title")} aria-describedby={dimensionId} onClick={(event) => openWork(work.id, event.currentTarget)}>
              <img src={art.thumbUrl(work.id, thumbWidth)} width={work.width} height={work.height} alt="" loading="lazy" />
              <span id={dimensionId} className="lb-tile-size">{`${number.format(work.width)} × ${number.format(work.height)}`}</span>
            </button>
          );
        })}
      </div>}
      {!viewing && readFeedback}
      {empty && loadState.phase === "ready" && !askFault && (
        <div className="lb-empty">
          <Images size={44} strokeWidth={1.5} aria-hidden="true" />
          <h2 className="lb-empty-title">{t("library.empty.title")}</h2>
          <p>{t("library.empty.hint")}</p>
        </div>
      )}
      {loadState.phase === "failed" && <div className={empty ? "lb-empty" : "lb-feedback"}>
        <p className="lb-problem" role="alert">{t("projects.problemBar", { detail: loadState.fault.code })}</p>
        {!failedMore && <button type="button" className="lb-act" onClick={() => load()}>{t("models.error.retry")}</button>}
      </div>}
      {loadState.phase === "loading" && !loadingMore && <p className={empty ? "lb-empty" : "lb-feedback"} role="status">
        <Loader2 size={16} className="lb-spinner" aria-hidden="true" />
        {t("models.loading")}
      </p>}
      {next != null && <button
        type="button"
        className="lb-act lb-more"
        aria-disabled={loadState.phase === "loading" || (loadState.phase === "failed" && !failedMore)}
        onClick={() => {
          if (loadState.phase === "ready") load(next);
          else if (failedMore) load(loadState.before);
        }}
      >
        {loadingMore ? <span className="lb-inline" role="status"><Loader2 size={16} className="lb-spinner" aria-hidden="true" />{t("models.loadingMore")}</span>
          : t(failedMore ? "models.error.retry" : "library.more")}
      </button>}
      {viewing && (
        <Lightbox
          items={items}
          currentId={viewing.id}
          onChange={selectWork}
          onClose={close}
          feedback={readFeedback}
          steps={{ repeat: async (work, part) => { const reason = await repeatSettings(work, part); if (reason === null) { close(); setSection("create"); } return reason; } }}
          actions={(item) => {
            const work = viewing.works.find((one) => one.id === item.id);
            return work ? <LibraryActions key={work.id} work={work} onGone={gone} /> : null;
          }}
        />
      )}
    </div>
  );
}
