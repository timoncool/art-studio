import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImagePlus, X } from "lucide-react";
import type { ModelCard } from "../../../../lib/art";
import { useCommands } from "../../../../lib/commands";
import { Tip } from "../../../Hint";
import { useCreate } from "../../createStore";
import { currentProjectVersion } from "../../../projects/current";
import { useSize } from "../../form/hooks";
import { addFiles, carriesPicture, cropToForm, layOutToForm, takeComposerDrop, takeDrop, workDropSlot, WORK_TYPE } from "./actions";
import { addVerdict, formatReferenceSize, layoutSize, limitOf, mentionAt, offered, pasteIsPicture, problemList, withMention, type Mention } from "./logic";
import { applyFix, clear, cutTo, dismissNotice, dismissOffer, remove, undoRemoval, urlOf, useReferences } from "./store";

const PICK = "art:pick-reference";

const pictures = (files: Iterable<File>) => Array.from(files).filter((file) => file.type.startsWith("image/") || /\.(jph|jxl)$/i.test(file.name));

/** The "Image" button of the composer: attaches reference images (when the model supports them) or starts img2img refinement. */
export function ReferenceButton() {
  const { t } = useTranslation();
  const slots = useReferences((s) => s.slots);
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const limit = model ? limitOf(model.caps) : 0;
  const img2imgOnly = limit === 0 && Boolean(model?.caps.refine);
  const why = img2imgOnly ? null : addVerdict(model, slots);
  const count = slots.filter((slot) => slot.enabled).length;
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const open = () => picker.current?.click();
    window.addEventListener(PICK, open);
    return () => window.removeEventListener(PICK, open);
  }, []);
  const hint = why ? t(why.key, why.values ?? {}) : img2imgOnly ? t("create.refs.img2imgHint") : t("create.refs.addHint");
  return (
    <>
      <Tip text={hint}>
        <span className="inline-flex">
          <button type="button" className="cr-chip" disabled={why !== null} aria-label={t("create.reference")} onClick={() => picker.current?.click()}>
            <ImagePlus size={16} />{t("create.reference")}{count > 0 && <span className="cr-muted mono">· {count}</span>}
          </button>
        </span>
      </Tip>
      <input
        ref={picker}
        type="file"
        accept="image/png,image/jpeg,image/webp,.jph,.jxl"
        multiple={!img2imgOnly}
        hidden
        aria-label={t("create.reference")}
        onChange={(event) => {
          const files = pictures(event.target.files ?? []);
          if (img2imgOnly) {
            if (files[0]) void useCreate.getState().startFrom(files[0]);
          } else {
            void addFiles(files);
          }
          event.target.value = "";
        }}
      />
    </>
  );
}

type Clip = { files: File[]; project: number };

/**
 * Everything of the references that lives with the prompt field: the strip of numbered chips, dropping and
 * pasting pictures, the `@` suggestion, the cut after a model switch and the palette commands.
 */
export default function ReferencesHost({ field, model }: { field: HTMLTextAreaElement | null; model: ModelCard | undefined }) {
  const { t, i18n } = useTranslation();
  const slots = useReferences((s) => s.slots);
  const detail = useReferences((s) => s.detail);
  const target = useSize(model);
  const [over, setOver] = useState<"work" | "file" | null>(null);
  const [clip, setClip] = useState<Clip | null>(null);
  const [match, setMatch] = useState<{ field: HTMLTextAreaElement; mention: Mention } | null>(null);
  const mention = match && match.field === field ? match.mention : null;
  const [chosen, setChosen] = useState(0);
  const notice = useReferences((s) => s.notice);
  const undo = useReferences((s) => s.undo !== null);
  const prompt = useCreate((s) => s.prompt);
  const limit = model ? limitOf(model.caps) : 0;
  const notes = problemList(slots, model ? limit : undefined, prompt);
  const refusal = addVerdict(model, slots);
  const modelId = model?.id;
  const choices = mention ? offered(slots, mention.query) : [];
  const live = useRef({ mention, choices, chosen });
  useEffect(() => { live.current = { mention, choices, chosen }; });

  useEffect(() => {
    if (limit > 0) cutTo(limit);
  }, [modelId, limit]);

  const group = t("create.layer.references");
  useCommands("references", [
    { id: "references-add", label: t("create.refs.cmd.add"), group, run: () => window.dispatchEvent(new Event(PICK)), disabled: addVerdict(model, slots) !== null },
    { id: "references-clear", label: t("create.refs.cmd.clear"), group, run: clear, disabled: slots.length === 0 },
  ]);

  useEffect(() => {
    const composer = field?.closest(".cr-composer") ?? document.querySelector(".cr-composer");
    if (!composer) return;
    let pending: AbortController | undefined;
    const onOver = (event: Event) => {
      const data = (event as DragEvent).dataTransfer;
      if (!carriesPicture(data)) return;
      event.preventDefault();
      if (workDropSlot(event.target, data) !== undefined) setOver(null);
      else setOver(data?.types.includes(WORK_TYPE) ? "work" : "file");
    };
    const onLeave = (event: Event) => {
      if (!composer.contains((event as DragEvent).relatedTarget as Node | null)) setOver(null);
    };
    const onDrop = (event: Event) => {
      const data = (event as DragEvent).dataTransfer;
      setOver(null);
      if (!carriesPicture(data) || !data) return;
      event.preventDefault();
      pending?.abort();
      const slotId = workDropSlot(event.target, data);
      if (slotId !== undefined) {
        event.stopPropagation();
        takeDrop(data, slotId);
        return;
      }
      pending = new AbortController();
      void takeComposerDrop(data, pending.signal);
    };
    composer.addEventListener("dragover", onOver);
    composer.addEventListener("dragleave", onLeave);
    composer.addEventListener("drop", onDrop);
    return () => {
      pending?.abort();
      composer.removeEventListener("dragover", onOver);
      composer.removeEventListener("dragleave", onLeave);
      composer.removeEventListener("drop", onDrop);
    };
  }, [field]);

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      const files = pictures(Array.from(event.clipboardData?.files ?? []));
      const target = event.target;
      const inField = target === field || (
        target instanceof HTMLTextAreaElement && target.matches(".cr-composer .pf-struct-scene")
      );
      if (!pasteIsPicture(inField, (event.clipboardData?.getData("text/plain") ?? "") !== "", files.length)) return;
      const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable);
      if (typing && !inField) return;
      event.preventDefault();
      if (inField) void addFiles(files);
      else setClip({ files, project: currentProjectVersion() });
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [field]);

  useEffect(() => {
    if (!clip) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setClip(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [clip]);

  const insert = (number: number) => {
    const now = live.current.mention;
    if (!field || !now) return;
    const made = withMention(field.value, now, number);
    useCreate.getState().set({ prompt: made.text });
    setMatch(null);
    requestAnimationFrame(() => {
      if (!field.isConnected) return;
      field.focus();
      field.setSelectionRange(made.caret, made.caret);
    });
  };
  const insertRef = useRef(insert);
  useEffect(() => { insertRef.current = insert; });

  useLayoutEffect(() => {
    if (!field) return;
    const look = () => {
      if (useCreate.getState().mode) return setMatch(null);
      const found = mentionAt(field.value, field.selectionStart ?? 0);
      setMatch(found ? { field, mention: found } : null);
      setChosen(0);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return;
      const { mention: open, choices: list, chosen: at } = live.current;
      if (!open || list.length === 0) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setChosen((at + (event.key === "ArrowDown" ? 1 : list.length - 1)) % list.length);
      } else if (event.key === "Enter" || event.key === "Tab") {
        if (event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        event.stopPropagation();
        insertRef.current(list[at]);
      } else if (event.key === "Escape") {
        event.preventDefault();
        setMatch(null);
      }
    };
    const onUp = (event: KeyboardEvent) => { if (!["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) look(); };
    const onBlur = () => setMatch(null);
    field.addEventListener("input", look);
    field.addEventListener("click", look);
    field.addEventListener("keyup", onUp);
    field.addEventListener("keydown", onKey, true);
    field.addEventListener("blur", onBlur);
    return () => {
      field.removeEventListener("input", look);
      field.removeEventListener("click", look);
      field.removeEventListener("keyup", onUp);
      field.removeEventListener("keydown", onKey, true);
      field.removeEventListener("blur", onBlur);
    };
  }, [field]);

  return (
    <>
      {over && <div className="cr-ref-drop" aria-hidden="true">{over === "work" ? t("create.refs.dropRecall") : refusal ? t(refusal.key, refusal.values ?? {}) : t("create.refs.drop")}</div>}
      {slots.length > 0 && (
        <ul className="cr-ref-strip" aria-label={t("create.layer.references")}>
          {slots.map((slot, at) => (
            <li key={slot.id} className={slot.enabled ? "" : "off"}>
              <button
                type="button"
                className={`cr-ref-chip ${slot.sent.state}`}
                data-reference-slot={slot.id}
                title={t("create.refs.remove", { n: at + 1 })}
                aria-label={t("create.refs.remove", { n: at + 1 })}
                onClick={() => remove(slot.id)}
              >
                <img src={urlOf(slot.source)} alt="" draggable={false} />
                <b className="mono">@{at + 1}</b>
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {notice && (
        <p className={`cr-ref-line cr-ref-notice${notice.key === "create.refs.removed" ? " cr-ref-undo" : ""}`} role="status">
          <span>{t(notice.key, notice.values ?? {})}</span>
          {undo && <button type="button" className="cr-link" onClick={undoRemoval}>{t("create.refs.undo")}</button>}
          <button type="button" className="cr-icon cr-small-icon" title={t("create.refs.dismiss")} aria-label={t("create.refs.dismiss")} onClick={dismissNotice}><X size={14} /></button>
        </p>
      )}
      {notes.map((note) => (
        <p key={note.id} className={`cr-ref-line${note.quiet ? " cr-muted" : " bad"}`}>
          {t(note.key, note.values ?? {})}
          {note.fix && (
            <>
              {" "}
              <button type="button" className="cr-link" onClick={() => note.fix && applyFix(note.fix)}>{t(note.fix.key, note.fix.values ?? {})}</button>
            </>
          )}
        </p>
      ))}
      {target && slots.map((slot, at) => slot.offer && slot.sent.state !== "failed" && (
        <div key={slot.id} className="cr-ref-offer">
          <b>{t("create.refs.slot", { n: at + 1 })}</b>
          <span>{t("create.refs.offer.text")}</span>
          <button type="button" className="cr-chip cr-small" onClick={() => cropToForm(slot)}>{t("create.refs.offer.crop")}</button>
          {(["fit", "extend"] as const).map((kind) => (
            <button key={kind} type="button" className="cr-chip cr-small" onClick={() => layOutToForm(slot, kind)}>
              {t(kind === "fit" ? "create.refs.offer.fit" : "create.refs.offer.extend")}{" "}
              <span className="cr-muted mono">{formatReferenceSize(layoutSize(slot, { kind, target }, detail), i18n.language)}</span>
            </button>
          ))}
          <button type="button" className="cr-chip cr-small" onClick={() => dismissOffer(slot.id)}>{t("create.refs.offer.keep")}</button>
        </div>
      ))}
      {mention && choices.length > 0 && (
        <ul className="cr-ref-pop cr-ref-mention" role="listbox" aria-label={t("create.refs.mention")}>
          {choices.map((number, at) => (
            <li key={number} role="option" aria-selected={at === chosen}>
              <button type="button" className={at === chosen ? "on" : ""} onMouseDown={(event) => { event.preventDefault(); insert(number); }}>
                <img src={urlOf(slots[number - 1].source)} alt="" draggable={false} />
                <span className="mono">@{number}</span>
                <span className="cr-muted">{t("create.refs.slot", { n: number })}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {clip && (
        <div className="cr-ref-pop cr-ref-paste" role="group" aria-label={t("create.refs.paste.title")}>
          <b>{t("create.refs.paste.title")}</b>
          <button type="button" className="cr-chip cr-small" autoFocus onClick={() => {
            if (clip.project === currentProjectVersion()) void addFiles(clip.files);
            setClip(null);
          }}>{t("create.refs.paste.reference")}</button>
          <button type="button" className="cr-chip cr-small gh" onClick={() => setClip(null)}>{t("create.refs.paste.cancel")}</button>
        </div>
      )}
    </>
  );
}
