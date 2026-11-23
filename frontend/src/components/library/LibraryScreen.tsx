import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Images, Sparkles, Trash2 } from "lucide-react";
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
import { askPromptFocus } from "../create/promptFocus";
import Lightbox from "../viewer/Lightbox";
import { itemOfWork } from "../viewer/lightboxLogic";
import { repeatSettings } from "../viewer/repeat";
import "./library.css";

const PAGE = 60;

// Only the latest "use its prompt" press of any row may fill the form.
let recalls = 0;

function LibraryActions({ work, onGone }: { work: WorkSummary; onGone: (id: string) => void }) {
  const { t } = useTranslation();
  const setSection = useStore((s) => s.setSection);
  const [problem, setProblem] = useState<string | null>(null);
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
    art.deleteWork(work.id).then(() => onGone(work.id)).catch((error: Error) => setProblem(error.message));
  };
  return (
    <>
      {problem && <p className="lb-problem">{problem}</p>}
      {recallFault && <FaultNote fault={recallFault} what={t("library.recallFailed", { detail: recallFault.detail })} why={t("prompts.fix.other")} action={{ label: t("create.prompt.retry"), run: again }} />}
      {work.prompt && <button type="button" className="lb-act" onClick={again}><Sparkles size={16} />{t("library.again")}</button>}
      <button type="button" className="lb-act" onClick={remove}><Trash2 size={16} />{t("library.delete")}</button>
    </>
  );
}

export default function LibraryScreen() {
  const { t } = useTranslation();
  const [works, setWorks] = useState<WorkSummary[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [problem, setProblem] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const setSection = useStore((s) => s.setSection);
  const [asked, setAsked] = useState<WorkSummary | null>(null);
  const [askProblem, setAskProblem] = useState("");
  const request = useLibraryNav((s) => s.request);
  const shown = useMemo(() => (asked && !works.some((work) => work.id === asked.id) ? [asked, ...works] : works), [asked, works]);
  const items = useMemo(() => shown.map(itemOfWork), [shown]);
  useEffect(() => {
    if (!request) return;
    const id = useLibraryNav.getState().take();
    if (!id) return;
    art.work(id)
      .then((read) => { setAskProblem(""); setAsked(summaryOf(read)); setOpen(id); })
      .catch((error: Error) => setAskProblem(`${t("library.readFailed")} ${error.message}`));
  }, [request, t]);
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
    setWorks((kept) => kept.filter((work) => work.id !== id));
    setAsked((one) => (one?.id === id ? null : one));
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
      {askProblem && <p className="lb-problem" role="alert">{askProblem}</p>}
      <div className="lb-grid">
        {works.map((work) => (
          <button key={work.id} type="button" className="lb-tile" title={work.prompt} aria-label={work.prompt || t("library.title")} onClick={() => setOpen(work.id)}>
            <img src={art.thumbUrl(work.id, 384)} alt="" loading="lazy" />
          </button>
        ))}
      </div>
      {next != null && <button type="button" className="lb-act lb-more" onClick={more}>{t("library.more")}</button>}
      {open && (
        <Lightbox
          items={items}
          currentId={open}
          onChange={setOpen}
          onClose={() => setOpen(null)}
          steps={{ repeat: async (work, part) => { const reason = await repeatSettings(work, part); if (reason === null) { setOpen(null); setSection("create"); } return reason; } }}
          actions={(item) => {
            const work = shown.find((one) => one.id === item.id);
            return work ? <LibraryActions key={work.id} work={work} onGone={gone} /> : null;
          }}
        />
      )}
    </div>
  );
}
