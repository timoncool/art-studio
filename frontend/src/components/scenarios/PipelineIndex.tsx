import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { getPipeline, listPipelines, type Pipeline } from "./pipelineClient";

type ReadResult<T> = { status: "loading" | "failed" } | { status: "ready"; value: T };

export default function PipelineIndex() {
  const { t } = useTranslation();
  const [list, setList] = useState<ReadResult<Pipeline[]>>({ status: "loading" });
  const [listAttempt, setListAttempt] = useState(0);
  const [selected, setSelected] = useState<Pipeline | null>(null);
  const [detail, setDetail] = useState<ReadResult<Pipeline>>({ status: "loading" });
  const [detailAttempt, setDetailAttempt] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const restore = useRef<string | null>(null);

  useEffect(() => {
    const request = new AbortController();
    void listPipelines(request.signal).then((value) => {
      if (!request.signal.aborted) setList({ status: "ready", value });
    }, () => {
      if (!request.signal.aborted) setList({ status: "failed" });
    });
    return () => request.abort();
  }, [listAttempt]);

  const selectedId = selected?.id;
  useEffect(() => {
    if (selectedId === undefined) return;
    const request = new AbortController();
    void getPipeline(selectedId, request.signal).then((value) => {
      if (!request.signal.aborted) setDetail({ status: "ready", value });
    }, () => {
      if (!request.signal.aborted) setDetail({ status: "failed" });
    });
    return () => request.abort();
  }, [selectedId, detailAttempt]);

  useLayoutEffect(() => {
    if (selectedId !== undefined) {
      backButton.current?.focus();
    } else if (restore.current !== null) {
      (rows.current.get(restore.current) ?? heading.current)?.focus();
      restore.current = null;
    }
  }, [selectedId]);

  function open(pipeline: Pipeline) {
    restore.current = pipeline.id;
    setDetail({ status: "loading" });
    setSelected(pipeline);
  }

  const panel = "rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]";
  return (
    <section className="min-h-0 flex-1 overflow-auto p-[clamp(12px,3vw,32px)]">
      <div className="mx-auto grid max-w-3xl gap-4">
        {selected && (
          <button ref={backButton} type="button" className="cr-chip min-h-11 justify-self-start" onClick={() => setSelected(null)}>
            <ArrowLeft size={16} className="rtl:rotate-180" aria-hidden="true" />{t("scenarios.back")}
          </button>
        )}
        <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold wrap-anywhere">
          {selected ? <bdi>{detail.status === "ready" ? detail.value.name : selected.name}</bdi> : t("rail.scenarios")}
        </h1>
        {selected ? (
          <>
            {detail.status === "loading" && <p role="status" className="cr-note">{t("scenarios.detailLoading")}</p>}
            {detail.status === "failed" && (
              <div className={`${panel} grid justify-items-start gap-3 p-4`}>
                <p role="alert">{t("scenarios.detailFailed")}</p>
                <button type="button" className="cr-chip min-h-11" onClick={() => {
                  backButton.current?.focus();
                  setDetail({ status: "loading" });
                  setDetailAttempt((attempt) => attempt + 1);
                }}>{t("scenarios.retry")}</button>
              </div>
            )}
            {detail.status === "ready" && (
              <div className={`${panel} grid gap-2 p-4`}>
                <h2 className="text-sm font-semibold">{t("scenarios.steps")}</h2>
                {detail.value.steps.length ? (
                  <ol className="grid list-decimal gap-2 ps-6 text-sm marker:text-[var(--color-muted)]">
                    {detail.value.steps.map((step) => <li className="ps-1 wrap-anywhere" key={step.id}><bdi>{step.label}</bdi></li>)}
                  </ol>
                ) : <p className="cr-note">{t("scenarios.noSteps")}</p>}
              </div>
            )}
          </>
        ) : (
          <>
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
                      onClick={() => open(pipeline)}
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
