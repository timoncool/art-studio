import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, Plus, Trash2, X } from "lucide-react";
import { named } from "../../lib/a11y";
import { art } from "../../lib/art";
import { useEscapeLayer } from "../../lib/escape";
import type { Board } from "../../lib/projectsApi";
import { useCreate } from "../create/createStore";
import { shownOf } from "../create/taskViews";
import { useProjects } from "./projectStore";

function moved(works: string[], at: number, by: 1 | -1): string[] {
  const next = [...works];
  [next[at], next[at + by]] = [next[at + by], next[at]];
  return next;
}

function BoardRow({ board, shown }: { board: Board; shown: string | null }) {
  const { t } = useTranslation();
  const store = useProjects.getState();
  const [name, setName] = useState(board.name);
  const rename = () => {
    const typed = name.trim();
    if (typed && typed !== board.name) void store.boardUpdate(board.id, { name: typed });
    else setName(board.name);
  };
  const has = !!shown && board.works.includes(shown);
  return (
    <li className="pj-board">
      <div className="pj-board-head">
        <input className="cr-input" value={name} aria-label={t("projects.boards.name")} onChange={(event) => setName(event.target.value)} onBlur={rename}
          onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
        <small className="mono">{t("projects.boards.count", { count: board.works.length })}</small>
        <button type="button" className="cr-chip cr-small" disabled={!shown || has} title={!shown ? t("projects.boards.noPicture") : has ? t("projects.boards.already") : undefined}
          onClick={() => { if (shown) void store.boardUpdate(board.id, { add: [shown] }); }}>
          <Plus size={14} />{t("projects.boards.addShown")}
        </button>
        <button type="button" className="pj-x" {...named(t("projects.boards.delete", { name: board.name }))} onClick={() => void store.boardDelete(board.id)}><Trash2 size={15} /></button>
      </div>
      {board.works.length === 0
        ? <p className="pj-muted">{t("projects.boards.empty")}</p>
        : (
          <ol className="pj-board-works">
            {board.works.map((work, at) => (
              <li key={work}>
                <img src={art.thumbUrl(work, 128)} alt="" />
                <span className="pj-board-acts">
                  <button type="button" disabled={at === 0} {...named(t("projects.boards.earlier"))} onClick={() => void store.boardUpdate(board.id, { order: moved(board.works, at, -1) })}><ChevronLeft size={14} /></button>
                  <button type="button" disabled={at === board.works.length - 1} {...named(t("projects.boards.later"))} onClick={() => void store.boardUpdate(board.id, { order: moved(board.works, at, 1) })}><ChevronRight size={14} /></button>
                  <button type="button" {...named(t("projects.boards.remove"))} onClick={() => void store.boardUpdate(board.id, { remove: [work] })}><X size={14} /></button>
                </span>
              </li>
            ))}
          </ol>
        )}
    </li>
  );
}

/** The boards of the open project: named, ordered lists of its pictures. A board never owns a picture: deleting one leaves the pictures. */
export default function BoardsDialog() {
  const { t } = useTranslation();
  const current = useProjects((s) => s.current);
  const problem = useProjects((s) => s.problem);
  const again = useProjects((s) => s.again);
  const undo = useProjects((s) => s.undo);
  const shown = useCreate((s) => { const { unit } = shownOf(s); return unit?.status === "done" ? unit.work : null; });
  const [name, setName] = useState("");
  const close = () => useProjects.getState().set({ boardsOpen: false });
  useEscapeLayer(close);
  if (!current) return null;
  const add = () => {
    const typed = name.trim();
    if (!typed) return;
    void useProjects.getState().boardCreate(typed).then((made) => { if (made) setName(""); });
  };
  return (
    <div className="pj-dialog-scrim glass-scrim" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div className="pj-dialog glass-panel" role="dialog" aria-modal="true" aria-labelledby="pj-boards-title">
        <div className="pj-dialog-head">
          <b id="pj-boards-title">{t("projects.boards.title", { name: current.name })}</b>
          <span className="cr-grow" />
          <button type="button" className="pj-x" {...named(t("projects.dismiss"))} onClick={close}><X size={16} /></button>
        </div>
        <p className="pj-muted">{t("projects.boards.about")}</p>
        {problem && (
          <div className="pj-fail" role="alert">
            {t(again ? "projects.problemBar" : "projects.problemBarNoRetry", { detail: problem })}{" "}
            {again && <button type="button" className="pj-link" onClick={() => again()}>{t("projects.save.retry")}</button>}
          </div>
        )}
        {undo && (
          <div className="pj-bar" role="status">
            <span className="pj-bar-text">{t(undo.words.key, undo.words.values ?? {})}</span>
            <button type="button" className="cr-chip cr-small" onClick={() => useProjects.getState().takeBack()}>{t("projects.undo")}</button>
          </div>
        )}
        <form className="pj-board-new" onSubmit={(event) => { event.preventDefault(); add(); }}>
          <input className="cr-input" value={name} placeholder={t("projects.boards.newPlaceholder")} aria-label={t("projects.boards.newPlaceholder")} onChange={(event) => setName(event.target.value)} />
          <button type="submit" className="cr-chip" disabled={!name.trim()}><Plus size={14} />{t("projects.boards.create")}</button>
        </form>
        {current.boards.length === 0
          ? <p className="pj-muted">{t("projects.boards.none")}</p>
          : <ul className="pj-boards">{current.boards.map((board) => <BoardRow key={board.id} board={board} shown={shown} />)}</ul>}
      </div>
    </div>
  );
}
