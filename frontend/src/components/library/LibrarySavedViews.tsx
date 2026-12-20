import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bookmark, ChevronDown, Trash2 } from "lucide-react";
import type { SearchState } from "../create/search/worksQuery";
import {
  copySavedSearch, readLibrarySavedViews, removeLibraryView, saveLibraryView, savedViewName,
  SAVED_VIEW_LIMIT, SAVED_VIEW_NAME_LIMIT, SAVED_VIEWS_KEY,
} from "./savedViewsStorage";

export default function LibrarySavedViews({ state, onApply, canSave = true }: {
  state: SearchState;
  canSave?: boolean;
  onApply: (state: SearchState) => void;
}) {
  const { t } = useTranslation();
  const [kept, setKept] = useState(readLibrarySavedViews);
  const [name, setName] = useState("");
  const [operationError, setOperationError] = useState<"readFailed" | "writeFailed" | "limit" | null>(null);
  const [status, setStatus] = useState<{ key: "saved" | "applied" | "removed"; name: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const details = useRef<HTMLDetailsElement>(null);
  const inputId = useId();
  const views = "views" in kept ? kept.views : [];
  const readFailed = "error" in kept;
  const atLimit = views.length >= SAVED_VIEW_LIMIT;
  const error = operationError ?? (readFailed ? "readFailed" : null);

  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key !== null && event.key !== SAVED_VIEWS_KEY) return;
      const result = readLibrarySavedViews();
      if ("views" in result) {
        setKept(result);
        setOperationError((previous) => previous === "readFailed" ? null : previous);
      } else setOperationError(result.error);
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, []);

  function keepChange(result: ReturnType<typeof saveLibraryView>, key: "saved" | "removed"): boolean {
    if ("error" in result) {
      setOperationError(result.error);
      setStatus(null);
      return false;
    }
    setKept({ views: result.views });
    setOperationError(null);
    setStatus(result.changed ? { key, name: result.changed.name } : null);
    return true;
  }

  const close = () => {
    details.current?.removeAttribute("open");
    details.current?.querySelector<HTMLElement>("summary")?.focus();
  };

  return (<>
    <details ref={details} className="lb-popover lb-saved-views" onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }} onKeyDown={(event) => {
      if (event.key !== "Escape" || !details.current?.open || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
      <summary title={t("library.savedViews.label")}>
        <Bookmark size={16} aria-hidden="true" /><span>{t("library.savedViews.label")}</span><ChevronDown size={14} aria-hidden="true" />
      </summary>
      <div className="lb-popover-panel grid min-w-0 gap-2">
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
          event.preventDefault();
          if (!canSave || !savedViewName(name) || atLimit) return;
          if (keepChange(saveLibraryView(name, state), "saved")) {
            setName("");
            input.current?.focus();
          }
        }}>
          <label className="grid min-w-0 grow gap-1" htmlFor={inputId}>
            {t("library.savedViews.name")}
            <input
              ref={input} className="cr-input min-w-0" id={inputId} value={name} maxLength={SAVED_VIEW_NAME_LIMIT}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </label>
          <button type="submit" className="cr-chip min-h-11" disabled={!canSave || !savedViewName(name) || atLimit}>
            {t("library.savedViews.save")}
          </button>
        </form>
        {views.length > 0 ? (
          <ul className="grid max-h-64 gap-1 overflow-y-auto py-1">
            {views.map((view) => (
              <li key={view.id} className="flex min-w-0 items-center gap-2 px-1">
                <button
                  type="button" className="cr-chip min-h-11 min-w-0 grow text-start wrap-anywhere"
                  aria-label={t("library.savedViews.apply", { name: view.name })}
                  onClick={() => {
                    onApply(copySavedSearch(view.state));
                    setStatus({ key: "applied", name: view.name });
                    close();
                  }}
                ><bdi>{view.name}</bdi></button>
                <button
                  type="button" className="cr-icon size-11 shrink-0"
                  aria-label={t("library.savedViews.remove", { name: view.name })}
                  title={t("library.savedViews.remove", { name: view.name })}
                  onClick={() => {
                    if (keepChange(removeLibraryView(view.id), "removed")) input.current?.focus();
                  }}
                ><Trash2 size={16} aria-hidden="true" /></button>
              </li>
            ))}
          </ul>
        ) : !error && <p className="cr-note">{t("library.savedViews.empty")}</p>}
        {error && (
          <p className="cr-note warn" role="alert">
            {t(`library.savedViews.${error}`, { count: SAVED_VIEW_LIMIT })}
          </p>
        )}
        {atLimit && error !== "limit" && <p className="cr-note">{t("library.savedViews.limit", { count: SAVED_VIEW_LIMIT })}</p>}
      </div>
    </details>
    <p className="sr-only" role="status">
      {status && t(`library.savedViews.${status.key}`, { name: status.name })}
    </p>
  </>);
}
