import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronRight, Pencil, Plus } from "lucide-react";
import { ApiError } from "../../lib/api";
import { useProjects } from "../projects/projectStore";
import PipelineEditor, { type PipelineTranslation } from "./PipelineEditor";
import { createPipelineDraft, getPipeline, listPipelines, renamePipeline, type Pipeline } from "./pipelineClient";

type ReadResult<T> = { status: "loading" | "failed" } | { status: "ready"; value: T };
type DraftPhase = "editing" | "saving" | "rejected" | "uncertain" | "refreshing" | "refreshFailed" | "review";
type Draft = { name: string; phase: DraftPhase };
type RenamePhase = "editing" | "saving" | "failed" | "conflict" | "refreshing" | "refreshFailed" | "refreshed";
type Rename = { name: string; phase: RenamePhase };
const utf8 = new TextEncoder();

function compareRegistryOrder(a: Pipeline, b: Pipeline): number {
  // Match the registry's UTF-8 byte order, including for supplementary characters.
  const first = utf8.encode(a.name);
  const second = utf8.encode(b.name);
  const sharedLength = Math.min(first.length, second.length);
  for (let index = 0; index < sharedLength; index++) {
    const difference = first[index] - second[index];
    if (difference !== 0) return difference;
  }
  if (first.length !== second.length) return first.length - second.length;
  // Canonical UUIDs contain only ASCII characters.
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

export default function PipelineIndex() {
  const { t } = useTranslation() as { t: PipelineTranslation };
  const [list, setList] = useState<ReadResult<Pipeline[]>>({ status: "loading" });
  const [listAttempt, setListAttempt] = useState(0);
  const [selected, setSelected] = useState<{ pipeline: Pipeline; needsRead: boolean } | null>(null);
  const [detail, setDetail] = useState<ReadResult<Pipeline>>({ status: "loading" });
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [rename, setRename] = useState<Rename | null>(null);
  const [editingSteps, setEditingSteps] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const draftButton = useRef<HTMLButtonElement>(null);
  const draftInput = useRef<HTMLInputElement>(null);
  const restoreDraft = useRef(false);
  const closedDraft = useRef<Draft | null>(null);
  const draftRequest = useRef<AbortController | null>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  const restoreRename = useRef(false);
  const renameRequest = useRef<AbortController | null>(null);
  const editStepsButton = useRef<HTMLButtonElement>(null);
  const restoreEditSteps = useRef(false);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const restore = useRef<string | null>(null);
  const draftNameId = useId();
  const draftIssueId = useId();
  const renameNameId = useId();
  const renameIssueId = useId();
  const draftOpen = draft !== null;
  const draftRejected = draft?.phase === "rejected";
  const waiting = draft?.phase === "saving" || draft?.phase === "refreshing";
  const needsRefresh = draft?.phase === "uncertain" || draft?.phase === "refreshFailed";
  const name = draft?.name.trim() ?? "";
  const nameTooLong = utf8.encode(name).length > 200;
  const canSave = name.length > 0 && !nameTooLong && !waiting && !needsRefresh;
  const renameOpen = rename !== null;
  const renaming = rename?.phase === "saving" || rename?.phase === "refreshing";
  const renameNeedsRefresh = rename?.phase === "conflict" || rename?.phase === "refreshFailed";
  const renamedName = rename?.name.trim() ?? "";
  const renamedNameTooLong = utf8.encode(renamedName).length > 200;
  const canRename = detail.status === "ready" && renamedName.length > 0 && renamedName !== detail.value.name
    && !renamedNameTooLong && !renaming && !renameNeedsRefresh;

  useEffect(() => {
    const request = new AbortController();
    void listPipelines(request.signal).then((value) => {
      if (!request.signal.aborted) setList({ status: "ready", value });
    }, () => {
      if (!request.signal.aborted) setList({ status: "failed" });
    });
    return () => request.abort();
  }, [listAttempt]);

  const selectedId = selected?.pipeline.id;
  const detailReadId = selected?.needsRead ? selectedId : undefined;
  useEffect(() => {
    if (detailReadId === undefined) return;
    const request = new AbortController();
    void getPipeline(detailReadId, request.signal).then((value) => {
      if (!request.signal.aborted) setDetail({ status: "ready", value });
    }, () => {
      if (!request.signal.aborted) setDetail({ status: "failed" });
    });
    return () => request.abort();
  }, [detailReadId, detailAttempt]);

  useEffect(() => () => {
    draftRequest.current?.abort();
    renameRequest.current?.abort();
  }, []);

  useLayoutEffect(() => useProjects.subscribe((current, previous) => {
    if (current.current?.id === previous.current?.id) return;
    draftRequest.current?.abort();
    draftRequest.current = null;
    closedDraft.current = null;
    restoreDraft.current = draftInput.current?.form?.contains(document.activeElement) ?? false;
    setDraft(null);
  }), []);

  useLayoutEffect(() => {
    if (selectedId !== undefined) {
      backButton.current?.focus();
    } else if (restore.current !== null) {
      (rows.current.get(restore.current) ?? heading.current)?.focus();
      restore.current = null;
    }
  }, [selectedId]);

  useLayoutEffect(() => {
    if (draftOpen) draftInput.current?.focus();
    else if (restoreDraft.current) {
      restoreDraft.current = false;
      draftButton.current?.focus();
    }
  }, [draftOpen]);

  useLayoutEffect(() => {
    if (draftRejected) draftInput.current?.focus();
  }, [draftRejected]);

  useLayoutEffect(() => {
    if (renameOpen) renameInput.current?.focus();
    else if (restoreRename.current) {
      restoreRename.current = false;
      renameButton.current?.focus();
    }
  }, [renameOpen]);

  useLayoutEffect(() => {
    if (!editingSteps && restoreEditSteps.current) {
      restoreEditSteps.current = false;
      (editStepsButton.current ?? backButton.current)?.focus();
    }
  }, [editingSteps]);

  function open(pipeline: Pipeline, known = false) {
    restore.current = pipeline.id;
    if (known) closedDraft.current = null;
    else if (draft) closedDraft.current = draft;
    setDraft(null);
    setDetail(known ? { status: "ready", value: pipeline } : { status: "loading" });
    setSelected({ pipeline, needsRead: !known });
  }

  function backToList() {
    renameRequest.current?.abort();
    renameRequest.current = null;
    setRename(null);
    setEditingSteps(false);
    setSelected(null);
  }

  function closeStepEditor() {
    restoreEditSteps.current = true;
    setEditingSteps(false);
  }

  function closeRename() {
    restoreRename.current = true;
    setRename(null);
  }

  function showDefinition(value: Pipeline) {
    setDetail({ status: "ready", value });
    setList((current) => current.status === "ready"
      ? {
        status: "ready",
        value: current.value.map((pipeline) => pipeline.id === value.id ? value : pipeline).sort(compareRegistryOrder),
      }
      : current);
  }

  async function saveRename() {
    if (!rename || !canRename || detail.status !== "ready" || renameRequest.current) return;
    const request = new AbortController();
    renameRequest.current = request;
    setRename({ ...rename, phase: "saving" });
    try {
      const value = await renamePipeline(detail.value, renamedName, request.signal);
      if (request.signal.aborted) return;
      showDefinition(value);
      closeRename();
    } catch (error) {
      if (request.signal.aborted) return;
      const conflict = error instanceof ApiError && error.code === "pipeline_conflict";
      setRename({ ...rename, phase: conflict ? "conflict" : "failed" });
      renameInput.current?.focus();
    } finally {
      if (renameRequest.current === request) renameRequest.current = null;
    }
  }

  async function refreshRename() {
    if (!rename || !renameNeedsRefresh || detail.status !== "ready" || renameRequest.current) return;
    const request = new AbortController();
    const current = detail.value;
    renameRequest.current = request;
    setRename({ ...rename, phase: "refreshing" });
    try {
      const value = await getPipeline(current.id, request.signal);
      if (request.signal.aborted) return;
      if (value.revision <= current.revision) {
        setRename({ ...rename, phase: "refreshFailed" });
        return;
      }
      showDefinition(value);
      setRename({ ...rename, phase: "refreshed" });
      renameInput.current?.focus();
    } catch {
      if (!request.signal.aborted) setRename({ ...rename, phase: "refreshFailed" });
    } finally {
      if (renameRequest.current === request) renameRequest.current = null;
    }
  }

  function openDraft() {
    setDraft(closedDraft.current ?? { name: "", phase: "editing" });
    closedDraft.current = null;
  }

  function cancelDraft() {
    if (draftRequest.current) return;
    closedDraft.current = draft;
    restoreDraft.current = true;
    setDraft(null);
  }

  async function saveDraft() {
    if (!draft || !canSave || draftRequest.current) return;
    const request = new AbortController();
    draftRequest.current = request;
    setDraft({ ...draft, phase: "saving" });
    try {
      const created = await createPipelineDraft(name, request.signal);
      if (request.signal.aborted) return;
      setList((current) => current.status === "ready"
        ? { status: "ready", value: [created, ...current.value.filter(({ id }) => id !== created.id)] }
        : { status: "ready", value: [created] });
      open(created, true);
    } catch (error) {
      if (request.signal.aborted) return;
      const rejected = error instanceof ApiError && error.code === "pipeline_invalid";
      setDraft({ ...draft, phase: rejected ? "rejected" : "uncertain" });
      if (!rejected) draftInput.current?.focus();
    } finally {
      if (draftRequest.current === request) draftRequest.current = null;
    }
  }

  async function refreshDraftList() {
    if (!draft || !needsRefresh || draftRequest.current) return;
    const request = new AbortController();
    draftRequest.current = request;
    setDraft({ ...draft, phase: "refreshing" });
    try {
      const value = await listPipelines(request.signal);
      if (request.signal.aborted) return;
      setList({ status: "ready", value });
      setDraft({ ...draft, phase: "review" });
      draftInput.current?.focus();
    } catch {
      if (!request.signal.aborted) setDraft({ ...draft, phase: "refreshFailed" });
    } finally {
      if (draftRequest.current === request) draftRequest.current = null;
    }
  }

  const panel = "rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]";
  const draftNameInvalid = nameTooLong || draftRejected;
  const draftMessage = draftRejected ? t("scenarios.draftRejected")
    : draft?.phase === "uncertain" ? t("scenarios.draftUnconfirmed")
    : draft?.phase === "refreshFailed" ? t("scenarios.draftRefreshFailed")
    : null;
  const renameMessage = rename?.phase === "failed" ? t("scenarios.renameFailed")
    : rename?.phase === "conflict" ? t("scenarios.renameConflict")
    : rename?.phase === "refreshFailed" ? t("scenarios.renameRefreshFailed")
    : null;
  return (
    <section className="min-h-0 flex-1 overflow-auto p-[clamp(12px,3vw,32px)]">
      <div className="mx-auto grid max-w-3xl gap-4">
        {selected && (
          <button ref={backButton} type="button" className="cr-chip min-h-11 justify-self-start" onClick={backToList}>
            <ArrowLeft size={16} className="rtl:rotate-180" aria-hidden="true" />{t("scenarios.back")}
          </button>
        )}
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <h1 ref={heading} tabIndex={-1} className="min-w-0 text-xl font-semibold wrap-anywhere">
            {selected ? <bdi>{detail.status === "ready" ? detail.value.name : selected.pipeline.name}</bdi> : t("rail.scenarios")}
          </h1>
          {!selected && list.status === "ready" && !draftOpen && (
            <button ref={draftButton} type="button" className="cr-main min-h-11" onClick={openDraft}>
              <Plus size={16} className="me-1.5" aria-hidden="true" />{t("scenarios.newDraft")}
            </button>
          )}
          {selected && detail.status === "ready" && !renameOpen && !editingSteps && (
            <button
              ref={renameButton} type="button" className="cr-chip min-h-11"
              onClick={() => setRename({ name: detail.value.name, phase: "editing" })}
            >
              <Pencil size={16} aria-hidden="true" />{t("scenarios.rename")}
            </button>
          )}
        </div>
        {selected ? (
          <>
            {rename && (
              <form
                className={`${panel} grid gap-3 p-4`}
                aria-label={t("scenarios.rename")}
                onSubmit={(event) => { event.preventDefault(); void saveRename(); }}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || renaming || event.defaultPrevented || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  event.stopPropagation();
                  closeRename();
                }}
              >
                <label htmlFor={renameNameId} className="grid min-w-0 gap-1 text-sm font-semibold">
                  {t("scenarios.draftName")}
                  <input
                    id={renameNameId} ref={renameInput} type="text" className="cr-input" value={rename.name} required readOnly={renaming}
                    aria-invalid={renamedNameTooLong || undefined} aria-describedby={renamedNameTooLong ? renameIssueId : undefined}
                    onChange={(event) => setRename({
                      name: event.currentTarget.value, phase: rename.phase === "failed" ? "editing" : rename.phase,
                    })}
                  />
                </label>
                {renamedNameTooLong && <p id={renameIssueId} className="cr-note warn">{t("scenarios.draftNameInvalid")}</p>}
                {renameMessage && <p role="alert" className="cr-note warn">{renameMessage}</p>}
                <div role="status" className={rename.phase === "refreshed" ? "cr-note" : "sr-only"}>
                  {rename.phase === "refreshed" ? t("scenarios.renameRefreshed")
                    : rename.phase === "saving" ? t("scenarios.renameSaving")
                    : rename.phase === "refreshing" ? t("scenarios.renameRefreshing") : null}
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button type="button" className="cr-chip min-h-11" disabled={renaming} onClick={closeRename}>{t("common.cancel")}</button>
                  {renameNeedsRefresh || rename.phase === "refreshing" ? (
                    <button
                      type="button" className={`cr-main min-h-11${renaming ? " off" : ""}`} aria-disabled={renaming || undefined}
                      onClick={() => { void refreshRename(); }}
                    >{t(rename.phase === "refreshing" ? "scenarios.renameRefreshing" : "scenarios.renameRefresh")}</button>
                  ) : (
                    <button type="submit" className={`cr-main min-h-11${canRename ? "" : " off"}`} aria-disabled={!canRename}>
                      {t(rename.phase === "saving" ? "scenarios.renameSaving" : "scenarios.renameSave")}
                    </button>
                  )}
                </div>
              </form>
            )}
            {detail.status === "loading" && <p role="status" className="cr-note">{t("scenarios.detailLoading")}</p>}
            {detail.status === "failed" && (
              <div className={`${panel} grid justify-items-start gap-3 p-4`}>
                <p role="alert">{t("scenarios.detailFailed")}</p>
                <button type="button" className="cr-chip min-h-11" onClick={(event) => {
                  if (event.currentTarget === document.activeElement) backButton.current?.focus();
                  setDetail({ status: "loading" });
                  setDetailAttempt((attempt) => attempt + 1);
                }}>{t("scenarios.retry")}</button>
              </div>
            )}
            {detail.status === "ready" && (editingSteps ? (
              <PipelineEditor
                key={detail.value.id} pipeline={detail.value} className={panel}
                onClose={closeStepEditor} onDefinition={showDefinition}
              />
            ) : (
              <div className={`${panel} grid gap-2 p-4`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">{t("scenarios.steps")}</h2>
                  {!renameOpen && detail.value.steps.length > 0 && (
                    <button ref={editStepsButton} type="button" className="cr-chip min-h-11" onClick={() => setEditingSteps(true)}>
                      {t("scenarios.editor.edit")}
                    </button>
                  )}
                </div>
                {detail.value.steps.length ? (
                  <ol className="grid list-decimal gap-2 ps-6 text-sm marker:text-[var(--color-muted)]">
                    {detail.value.steps.map((step) => <li className="ps-1 wrap-anywhere" key={step.id}><bdi>{step.label}</bdi></li>)}
                  </ol>
                ) : <p className="cr-note">{t("scenarios.noSteps")}</p>}
              </div>
            ))}
          </>
        ) : (
          <>
            {draft && (
              <form
                className={`${panel} grid gap-3 p-4`}
                aria-label={t("scenarios.newDraft")}
                onSubmit={(event) => { event.preventDefault(); void saveDraft(); }}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || waiting || event.defaultPrevented || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  event.stopPropagation();
                  cancelDraft();
                }}
              >
                <label htmlFor={draftNameId} className="grid min-w-0 gap-1 text-sm font-semibold">
                  {t("scenarios.draftName")}
                  <input
                    id={draftNameId} ref={draftInput} type="text" className="cr-input" value={draft.name} required readOnly={waiting}
                    aria-invalid={draftNameInvalid || undefined} aria-describedby={draftNameInvalid ? draftIssueId : undefined}
                    onChange={(event) => setDraft({
                      name: event.currentTarget.value, phase: draft.phase === "rejected" ? "editing" : draft.phase,
                    })}
                  />
                </label>
                {nameTooLong && <p id={draftIssueId} className="cr-note warn">{t("scenarios.draftNameInvalid")}</p>}
                {draftMessage && (
                  <p id={draftRejected && !nameTooLong ? draftIssueId : undefined} role="alert" className="cr-note warn">
                    {draftMessage}
                  </p>
                )}
                <div role="status" className={draft.phase === "review" ? "cr-note" : "sr-only"}>
                  {draft.phase === "review" ? t("scenarios.draftReview")
                    : draft.phase === "saving" ? t("scenarios.draftCreating")
                    : draft.phase === "refreshing" ? t("scenarios.draftRefreshing") : null}
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button type="button" className="cr-chip min-h-11" disabled={waiting} onClick={cancelDraft}>{t("common.cancel")}</button>
                  {needsRefresh || draft.phase === "refreshing" ? (
                    <button
                      type="button" className={`cr-main min-h-11${waiting ? " off" : ""}`} aria-disabled={waiting || undefined}
                      onClick={() => { void refreshDraftList(); }}
                    >{t(draft.phase === "refreshing" ? "scenarios.draftRefreshing" : "scenarios.draftRefresh")}</button>
                  ) : (
                    <button type="submit" className={`cr-main min-h-11${canSave ? "" : " off"}`} aria-disabled={!canSave}>
                      {t(draft.phase === "saving" ? "scenarios.draftCreating" : "scenarios.draftCreate")}
                    </button>
                  )}
                </div>
              </form>
            )}
            {list.status === "loading" && <p role="status" className="cr-note">{t("scenarios.listLoading")}</p>}
            {list.status === "failed" && (
              <div className={`${panel} grid justify-items-start gap-3 p-4`}>
                <p role="alert">{t("scenarios.listFailed")}</p>
                <button type="button" className="cr-chip min-h-11" onClick={() => {
                  heading.current?.focus();
                  setList({ status: "loading" });
                  setListAttempt((attempt) => attempt + 1);
                }}>{t("scenarios.retry")}</button>
              </div>
            )}
            {list.status === "ready" && (list.value.length ? (
              <ul className={`${panel} divide-y divide-[var(--color-border)]`}>
                {list.value.map((pipeline) => (
                  <li className="p-1" key={pipeline.id}>
                    <button
                      ref={(node) => {
                        if (node) rows.current.set(pipeline.id, node);
                        else rows.current.delete(pipeline.id);
                      }}
                      type="button" className="flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-start text-sm hover:bg-[var(--color-surface-2)]"
                      disabled={waiting} onClick={() => { if (!draftRequest.current) open(pipeline); }}
                    >
                      <bdi className="min-w-0 wrap-anywhere">{pipeline.name}</bdi>
                      <ChevronRight size={16} className="shrink-0 text-[var(--color-muted)] rtl:rotate-180" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="cr-note">{t("scenarios.empty")}</p>)}
          </>
        )}
      </div>
    </section>
  );
}
