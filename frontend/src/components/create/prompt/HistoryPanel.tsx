import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
import { codedText } from "../../../lib/errorText";
import { projectsApi, type HistoryItem } from "../../../lib/projectsApi";
import { currentProjectId } from "../../projects/current";
import { captionToText, structuredCaption } from "./zones";
import Popover from "./Popover";

type Scope = "project" | "all";

/** The prompt history by the clock of the toolbar: the latest hundred prompts the service keeps, of the open project or of all work, narrowed by typed text; a click puts one into the field. */
export default function HistoryPanel({ anchor, onClose, onUse }: { anchor: RefObject<HTMLElement | null>; onClose: () => void; onUse: (text: string) => void }) {
  const { t, i18n } = useTranslation();
  const [project] = useState(currentProjectId);
  const [scope, setScope] = useState<Scope>(project ? "project" : "all");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [kept, setKept] = useState(100);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const editor = anchor.current?.closest(".cr-composer")?.querySelector<HTMLTextAreaElement>('textarea[data-key-area="prompt"]');
    const frame = window.requestAnimationFrame(() => input.current?.focus());
    return () => {
      window.cancelAnimationFrame(frame);
      if (editor?.isConnected) editor.focus();
    };
  }, [anchor]);
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      projectsApi.history({ project: scope === "project" && project ? project : undefined, q: query.trim() || undefined })
        .then((answer) => { if (live) { setItems(answer.history); setKept(answer.kept); setError(null); } })
        .catch((problem: unknown) => { if (live) setError(codedText(problem)); });
    }, query ? 200 : 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [scope, query, project, ask]);
  useEffect(() => {
    const away = (event: MouseEvent) => {
      const target = event.target as Node;
      if (anchor.current?.contains(target) || (target instanceof Element && target.closest(".pf-history"))) return;
      onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", key, true);
    };
  }, [anchor, onClose]);
  const when = (seconds: number) => new Date(seconds * 1000).toLocaleString(i18n.language, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <Popover anchor={anchor} className="pf-history" role="dialog" label={t("create.history.title")} align="right">
      <div className="pf-history-head">
        <Search size={15} aria-hidden="true" />
        <input ref={input} value={query} placeholder={t("create.history.search")} aria-label={t("create.history.search")} onChange={(event) => setQuery(event.target.value)} />
        {project && (
          <span className="cr-seg" role="group" aria-label={t("create.history.scope")}>
            {(["project", "all"] as const).map((one) => (
              <button key={one} type="button" className={scope === one ? "on" : ""} aria-pressed={scope === one} onClick={() => setScope(one)}>{t(`create.history.${one}`)}</button>
            ))}
          </span>
        )}
      </div>
      {error && (
        <div className="pf-fail" role="alert">
          {t("create.history.failed", { detail: error })}{" "}
          <button type="button" className="pj-link" onClick={() => setAsk((n) => n + 1)}>{t("projects.save.retry")}</button>
        </div>
      )}
      {items && items.length === 0 && !error && (
        <p className="pf-history-none">{query.trim() ? t("create.history.nothingFor", { text: query.trim() }) : t("create.history.empty", { kept })}</p>
      )}
      {items && items.length > 0 && (
        <ul className="pf-history-list">
          {items.map((item) => {
            const structured = structuredCaption(item.prompt);
            const shown = structured ? captionToText(structured) || item.prompt : item.prompt;
            return (
              <li key={`${item.at}:${item.prompt}`}>
                <button type="button" onClick={() => { onUse(item.prompt); onClose(); }}>
                  <span>{shown}</span>
                  <small className="mono">{when(item.at)}</small>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="pf-history-keys">{t("create.history.keys", { kept })}</p>
    </Popover>
  );
}
