import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { ArtError } from "../../lib/art";
import { poseApi, type PoseApi, type PosePreset, type PoseScene } from "./poseApi";

type ListResult = { attempt: number } & ({ presets: PosePreset[] } | { error: unknown });
type Selection = { id: string };
type PreviewResult = { selection: Selection } &
  ({ scene: PoseScene; bitmap: Blob; url: string; release(): void } | { error: unknown });

function PoseProblem({ error, retry }: { error: unknown; retry(): void }) {
  const { t } = useTranslation();
  const refusal = error instanceof ArtError ? error : undefined;
  const key = refusal?.code === "pose_busy" ? "busy"
    : refusal?.code === "pose_missing" ? "missing"
    : refusal?.code === "pose_unavailable" || refusal?.status === 404 || refusal?.status === 503 ? "unavailable"
    : "failed";
  const detail = key === "failed" && refusal?.code.startsWith("pose_") && refusal.code !== "pose_bad_response" && refusal.message;
  return (
    <div role="alert" className="pf-fail flex flex-wrap items-center gap-2">
      <span>{detail || t(`pose.picker.${key}`)}</span>
      <button type="button" className="cr-chip cr-small" onClick={retry}>{t("pose.picker.retry")}</button>
    </div>
  );
}

function PickerPanel({ id, api, trigger, onPick, close }: {
  id: string;
  api: PoseApi;
  trigger: RefObject<HTMLButtonElement | null>;
  onPick(scene: PoseScene, bitmap: Blob): void;
  close(): void;
}) {
  const { t, i18n } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const [listResult, setListResult] = useState<ListResult>();
  const [selection, setSelection] = useState<Selection>();
  const [previewResult, setPreviewResult] = useState<PreviewResult>();
  const [visibleUrl, setVisibleUrl] = useState<string>();
  const group = useRef<HTMLDivElement>(null);
  const list = listResult?.attempt === attempt ? listResult : undefined;
  const presets = list && "presets" in list ? list.presets : [];
  const preview = previewResult?.selection === selection ? previewResult : undefined;
  const image = preview && "scene" in preview ? preview : undefined;
  const ready = image && image.url === visibleUrl ? image : undefined;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const presets = await api.presets(signal);
        if (!signal.aborted) setListResult({ attempt, presets });
      } catch (error) {
        if (!signal.aborted) setListResult({ attempt, error });
      }
    };
    void load();
    return () => controller.abort();
  }, [api, attempt]);

  useLayoutEffect(() => {
    if (!selection) return;
    const controller = new AbortController();
    const { signal } = controller;
    let ownedUrl: string | undefined;
    const release = () => {
      if (ownedUrl) URL.revokeObjectURL(ownedUrl);
      ownedUrl = undefined;
    };
    const load = async () => {
      try {
        const scene = await api.preset(selection.id, signal);
        if (signal.aborted) return;
        const bitmap = await api.render(scene, signal);
        if (signal.aborted) return;
        const url = URL.createObjectURL(bitmap);
        ownedUrl = url;
        setPreviewResult({ selection, scene, bitmap, url, release });
      } catch (error) {
        if (!signal.aborted) setPreviewResult({ selection, error });
      }
    };
    void load();
    return () => {
      controller.abort();
      release();
    };
  }, [api, selection]);

  const focusList = () => {
    (group.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')
      ?? group.current?.querySelector<HTMLButtonElement>("button"))?.focus();
  };
  useLayoutEffect(() => {
    // A slow list response should not take focus away from another control.
    if (list && (document.activeElement === trigger.current || document.activeElement === document.body)) focusList();
  }, [list, trigger]);

  const choose = (id: string) => {
    if (id !== selection?.id) setSelection({ id });
  };
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    const key = event.key;
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return;
    const radios = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    const current = radios.indexOf(event.target as HTMLButtonElement);
    if (current === -1 || !radios.length) return;
    const nextKey = i18n.dir() === "rtl" ? "ArrowLeft" : "ArrowRight";
    const delta = key === "ArrowDown" || key === nextKey ? 1 : -1;
    const next = key === "Home" ? 0 : key === "End" ? radios.length - 1 : (current + delta + radios.length) % radios.length;
    event.preventDefault();
    event.stopPropagation();
    radios[next].focus();
    choose(presets[next].id);
  };
  const retry = () => {
    if (!selection) return;
    focusList();
    setSelection({ id: selection.id });
  };

  return (
    <section id={id} aria-label={t("pose.picker.title")} className="grid min-w-0 gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-2">
      {!list && <p role="status">{t("pose.picker.loading")}</p>}
      {list && "error" in list && <PoseProblem error={list.error} retry={() => {
        trigger.current?.focus();
        setAttempt(value => value + 1);
      }} />}
      {list && "presets" in list && presets.length === 0 && <p role="status">{t("pose.picker.empty")}</p>}
      {presets.length > 0 && (
        <div ref={group} role="radiogroup" aria-label={t("pose.picker.list")} className="flex flex-wrap gap-1.5" onKeyDown={step}>
          {presets.map((preset, index) => {
            const checked = selection?.id === preset.id;
            return <button key={preset.id} type="button" role="radio" aria-checked={checked}
              tabIndex={checked || (!selection && index === 0) ? 0 : -1}
              className="cr-chip cr-small aria-checked:border-[var(--color-accent)]" onClick={() => choose(preset.id)}>
              {preset.label}
            </button>;
          })}
        </div>
      )}
      {selection && (!preview || image && !ready) && <p role="status">{t("pose.picker.rendering")}</p>}
      {preview && "error" in preview && <PoseProblem error={preview.error} retry={retry} />}
      {image && <img key={image.url} src={image.url} width={image.scene.width} height={image.scene.height}
        alt={t("pose.picker.preview")} className="block max-h-64 w-full rounded object-contain"
        onLoad={() => setVisibleUrl(image.url)} onError={() => {
          image.release();
          setPreviewResult({ selection: image.selection, error: new ArtError("pose_bad_response", "", {}) });
        }} />}
      {presets.length > 0 && <button type="button" className="cr-chip cr-small justify-self-start" disabled={!ready} onClick={() => {
        if (!ready) return;
        close();
        onPick(ready.scene, ready.bitmap);
      }}>{t("pose.picker.confirm")}</button>}
    </section>
  );
}

export default function PosePresetPicker({ onPick, api = poseApi }: { onPick(scene: PoseScene, bitmap: Blob): void; api?: PoseApi }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div className="grid min-w-0 gap-2" onKeyDown={event => {
      if (!open || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
      <button ref={trigger} type="button" className="cr-chip cr-small justify-self-start" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => { if (open) close(); else setOpen(true); }}>{t("pose.picker.title")}</button>
      {open && <PickerPanel id={id} api={api} trigger={trigger} onPick={onPick} close={close} />}
    </div>
  );
}
