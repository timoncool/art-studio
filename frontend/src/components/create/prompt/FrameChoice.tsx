import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, ImageOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Group, Option } from "./frame";

type OptionPreviews = ReadonlyMap<string, string>;
export type FramePreviewIndex = Partial<Record<Exclude<Group, "palette">, OptionPreviews>>;

type Choice = { id: string | null; label: string; src?: string };
type PreviewFailure = { src: string; retrying: boolean };

type Props = {
  label: string;
  noneLabel: string;
  options: Option[];
  name: (option: Option) => string;
  value: string | null;
  previews: OptionPreviews;
  onChoose: (id: string | null) => void;
};

function Preview({ src, failed, className, onError, onLoad }: {
  src?: string;
  failed: boolean;
  className: string;
  onError: () => void;
  onLoad?: () => void;
}) {
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center overflow-hidden rounded-sm bg-surface-2 ${className}`}>
      {failed
        ? <ImageOff size={14} className="text-bad" />
        : src && <img key={src} src={src} alt="" className="h-full w-full object-cover" onError={onError} onLoad={onLoad} />}
    </span>
  );
}

export default function FrameChoice({ label, noneLabel, options, name, value, previews, onChoose }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<ReadonlyMap<string, PreviewFailure>>(new Map());
  const choices: Choice[] = [
    { id: null, label: noneLabel },
    ...options.map((option) => ({ id: option.id, label: name(option), src: previews.get(option.id) })),
  ];
  const selected = choices.find((choice) => choice.id === value);
  const unavailable = ({ id, src }: Choice) => id !== null && (!src || failed.get(id)?.src === src);
  const selectedFailed = selected !== undefined && unavailable(selected);
  const showError = selectedFailed || (open && choices.some(unavailable));
  const errorId = `${id}-preview-error`;
  const preview = (choice: Choice, className: string, isTile = false) => {
    const { id: choiceId, src } = choice;
    const failure = choiceId === null ? undefined : failed.get(choiceId);
    const retrying = isTile && failure?.src === src && failure?.retrying;
    return (
      <Preview src={src} failed={unavailable(choice) && !retrying} className={className}
        onError={() => {
          if (choiceId !== null && src) {
            setFailed((previous) => new Map(previous).set(choiceId, { src, retrying: false }));
          }
        }}
        onLoad={() => {
          if (!retrying || choiceId === null) return;
          setFailed((previous) => {
            if (previous.get(choiceId) !== failure) return previous;
            const remaining = new Map(previous);
            remaining.delete(choiceId);
            return remaining;
          });
        }} />
    );
  };

  useLayoutEffect(() => {
    if (open) list.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
  }, [open, value]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const openList = () => {
    // The thumbnail keeps its error until the reopened tile loads the same source.
    const failures = new Map<string, PreviewFailure>();
    if (selectedFailed && selected?.id != null && selected.src) {
      failures.set(selected.id, { src: selected.src, retrying: true });
    }
    setFailed(failures);
    setOpen(true);
  };
  const commit = (choiceId: string | null) => {
    close();
    onChoose(choiceId);
  };

  const onOptionKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number;
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowUp": next = Math.max(0, index - 1); break;
      case "ArrowRight":
      case "ArrowDown": next = Math.min(choices.length - 1, index + 1); break;
      case "Home": next = 0; break;
      case "End": next = choices.length - 1; break;
      case "Enter":
      case " ":
        event.preventDefault();
        commit(choices[index].id);
        return;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      default: return;
    }
    event.preventDefault();
    list.current?.querySelectorAll<HTMLButtonElement>('[role="option"]')[next]?.focus();
  };

  return (
    <div className={`flex min-w-0 flex-col gap-1 ${open ? "col-span-full" : ""}`}>
      <span id={`${id}-label`} className="text-xs text-muted">{label}</span>
      <button
        ref={trigger} type="button" aria-haspopup="listbox" aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined} aria-labelledby={`${id}-label ${id}-value`}
        aria-describedby={selectedFailed ? errorId : undefined}
        className="flex min-h-8 items-center gap-2 rounded-md border border-border bg-surface px-2 text-left text-sm text-text focus-visible:outline-2 focus-visible:outline-accent"
        onPointerDown={(event) => { if (open) event.preventDefault(); }}
        onClick={() => { if (open) close(); else openList(); }}
      >
        {selected && selected.id !== null && preview(selected, "h-5 w-8")}
        <span id={`${id}-value`} className="min-w-0 flex-1 wrap-anywhere">{selected?.label}</span>
        <ChevronDown size={14} aria-hidden="true" className="shrink-0" />
      </button>
      {open && (
        <div
          ref={list} id={`${id}-list`} role="listbox" aria-labelledby={`${id}-label`}
          className="grid max-h-64 grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-2 overflow-y-auto rounded-md border border-border bg-surface p-2"
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
        >
          {choices.map((choice, index) => {
            const active = choice.id === value;
            return (
              <button
                key={choice.id ?? ""} type="button" role="option" aria-selected={active} tabIndex={-1}
                aria-describedby={unavailable(choice) ? errorId : undefined}
                className="flex min-w-0 flex-col items-start gap-1 rounded-md border border-border bg-surface p-2 text-left text-xs text-text aria-selected:border-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                onClick={() => commit(choice.id)} onKeyDown={(event) => onOptionKey(event, index)}
              >
                {preview(choice, "h-14 w-full", true)}
                <span className="flex w-full items-start justify-between gap-1">
                  <span className="min-w-0 wrap-anywhere">{choice.label}</span>
                  {active && <Check size={14} aria-hidden="true" className="shrink-0 text-accent" />}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {showError && <span id={errorId} className="pf-fail" role="alert">{t("canvas.drop.invalidImage")}</span>}
    </div>
  );
}
