import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Images, Sparkles, Trash2, X } from "lucide-react";
import { art, type WorkSummary } from "../../lib/art";
import { useChanged, WORKS_CHANGED } from "../../lib/mcpBridge";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import "./library.css";

const PAGE = 60;

function Viewer({ work, onClose, onGone }: { work: WorkSummary; onClose: () => void; onGone: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const setSection = useStore((s) => s.setSection);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const made = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(new Date(work.created_at * 1000));
  const again = () => {
    useCreate.getState().set({ prompt: work.prompt });
    if (work.task) useCreate.getState().select(work.task);
    setSection("create");
  };
  const remove = () => {
    art.deleteWork(work.id).then(() => onGone(work.id)).catch((error: Error) => setProblem(error.message));
  };
  return (
    <div className="lb-viewer glass-scrim" role="dialog" aria-modal="true" aria-label={work.prompt || t("library.title")} onClick={onClose}>
      <div className="lb-view" onClick={(event) => event.stopPropagation()}>
        <img className="lb-picture" src={art.fileUrl(work.id)} alt={work.prompt} />
        <aside className="lb-facts">
          <button type="button" className="lb-icon lb-close" title={t("library.close")} aria-label={t("library.close")} onClick={onClose}><X size={16} /></button>
          {work.prompt && <p className="lb-prompt">{work.prompt}</p>}
          <dl>
            <dt>{t("library.model")}</dt><dd>{work.model}</dd>
            <dt>{t("library.size")}</dt><dd className="mono">{work.width} × {work.height}</dd>
            <dt>{t("library.seed")}</dt><dd className="mono">{work.seed}</dd>
            <dt>{t("library.made")}</dt><dd>{made}</dd>
          </dl>
          {problem && <p className="lb-problem">{problem}</p>}
          <div className="lb-buttons">
            {work.prompt && <button type="button" className="lb-act" onClick={again}><Sparkles size={16} />{t("library.again")}</button>}
            <button type="button" className="lb-act" onClick={remove}><Trash2 size={16} />{t("library.delete")}</button>
          </div>
        </aside>
      </div>
    </div>
  );
}

export default function LibraryScreen() {
  const { t } = useTranslation();
  const [works, setWorks] = useState<WorkSummary[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [problem, setProblem] = useState("");
  const [open, setOpen] = useState<WorkSummary | null>(null);
  const first = useCallback(() => {
    art.works({ limit: PAGE })
      .then((page) => { setWorks(page.works); setNext(page.next); setState("ready"); })
      .catch((error: Error) => { setProblem(error.message); setState("failed"); });
  }, []);
  useEffect(first, [first]);
  useChanged(WORKS_CHANGED, first);
  const more = () => {
    if (next == null) return;
    art.works({ limit: PAGE, before: next })
      .then((page) => { setWorks((shown) => [...shown, ...page.works]); setNext(page.next); })
      .catch((error: Error) => { setProblem(error.message); setState("failed"); });
  };
  const gone = (id: string) => {
    setWorks((shown) => shown.filter((work) => work.id !== id));
    setOpen(null);
  };
  if (state === "failed") return <div className="lb-empty"><p className="lb-problem">{problem}</p></div>;
  if (state === "ready" && works.length === 0) {
    return (
      <div className="lb-empty">
        <Images size={44} strokeWidth={1.5} />
        <div className="lb-empty-title">{t("library.empty.title")}</div>
        <div>{t("library.empty.hint")}</div>
      </div>
    );
  }
  return (
    <div className="lb-screen">
      <div className="lb-grid">
        {works.map((work) => (
          <button key={work.id} type="button" className="lb-tile" title={work.prompt} aria-label={work.prompt || t("library.title")} onClick={() => setOpen(work)}>
            <img src={art.thumbUrl(work.id, 384)} alt="" loading="lazy" />
          </button>
        ))}
      </div>
      {next != null && <button type="button" className="lb-act lb-more" onClick={more}>{t("library.more")}</button>}
      {open && <Viewer work={open} onClose={() => setOpen(null)} onGone={gone} />}
    </div>
  );
}
