import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { art, type ModelCard, type PromptAsk } from "../../../lib/art";
import { PROMPTS_CHANGED, useChanged } from "../../../lib/mcpBridge";
import { accept, suggest, wordAt, type Suggestion, type Tag } from "./autocomplete";
import { errorRange, slices, type Fault } from "./faults";
import { editText, isShownEdit } from "./edit";
import { usePromptUi } from "./promptUi";
import { loadTags } from "./tagDictionary";
import { useEffectivePromptRequest } from "./usePromptTools";
import Popover from "./Popover";
import "./prompt.css";

const NO_NAMES: string[] = [];
const SAMPLE_DELAY_MS = 350;
const graphemes = new Intl.Segmenter();

export function PromptBudget({ model, value }: { model: ModelCard; value: string }) {
  const { t, i18n } = useTranslation();
  const request = useEffectivePromptRequest(model, value);
  const ask = useMemo(() => JSON.parse(request) as PromptAsk, [request]);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ ask: PromptAsk; revision: number; count: number | null } | null>(null);
  const hasSample = Boolean(ask.prompt || ask.styles?.length);
  useChanged(PROMPTS_CHANGED, (notice) => {
    if (!notice.preview) setRevision((previous) => previous + 1);
  });

  useEffect(() => {
    if (!hasSample) return;
    let active = true;
    const timer = window.setTimeout(() => {
      art.compose(ask, { automatic: true }).then(
        (sample) => {
          if (!active) return;
          const count = typeof sample?.prompt === "string" ? Array.from(graphemes.segment(sample.prompt)).length : null;
          setResult({ ask, revision, count });
        },
        () => {
          if (active) setResult({ ask, revision, count: null });
        },
      );
    }, SAMPLE_DELAY_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [ask, hasSample, revision]);

  if (!hasSample) return null;
  const count = result?.ask === ask && result.revision === revision ? result.count : undefined;
  const length = count === undefined ? t("prompts.budget.loading") : count === null ? t("prompts.budget.unavailable")
    : t("prompts.budget.characters", { count, length: count.toLocaleString(i18n.language) });
  return (
    <div className="pf-why" role="status">
      <span>{length}</span>
      <span aria-hidden="true"> · </span>
      <span title={t("prompts.budget.encoderDetail")}>{t("prompts.budget.encoder")}</span>
    </div>
  );
}

function Highlighted({ text, range }: { text: string; range: [number, number] | null }) {
  const parts = useMemo(() => slices(text, range), [text, range]);
  return (
    <>
      {parts.map((part, at) => (part.kind === "text" && !part.marked ? part.text : <span key={at} className={`pf-${part.marked ? "error" : part.kind}`}>{part.text}</span>))}
      {text.endsWith("\n") ? "\n" : ""}
    </>
  );
}

/** The prompt box: a transparent textarea over a mirror that colours the syntax, so typing, undo, IME and selection stay the browser's own. */
export default function PromptField({ boxRef, value, onChange, placeholder, wildcards = NO_NAMES, fault = null }: {
  boxRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  /** The names of the wildcard lists the service has. */
  wildcards?: string[];
  /** A refusal of the text the service found; its position is marked in the text. */
  fault?: Fault | null;
}) {
  const { t } = useTranslation();
  const [tags, setTags] = useState<Tag[]>([]);
  const [tagsFailed, setTagsFailed] = useState<string | null>(null);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const [scroll, setScroll] = useState(0);
  const [lit, setLit] = useState(false);
  const typed = useRef(value);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    loadTags().then((loaded) => { if (alive) setTags(loaded); }, (problem) => { if (alive) setTagsFailed(problem instanceof Error ? problem.message : String(problem)); });
    return () => { alive = false; };
  }, []);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = "0px";
    box.style.height = `${Math.min(box.scrollHeight, 240)}px`;
  }, [value, boxRef]);

  useEffect(() => {
    if (value === typed.current) return;
    typed.current = value;
    setLit(true);
    const timer = window.setTimeout(() => setLit(false), 900);
    return () => window.clearTimeout(timer);
  }, [value]);

  const word = useMemo(() => (focused && !dismissed ? wordAt(value, Math.min(caret, value.length)) : null), [focused, dismissed, value, caret]);
  const options = useMemo(() => (word ? suggest(word, tags, wildcards) : []), [word, tags, wildcards]);
  const range = useMemo(() => errorRange(value, fault?.position ?? null), [value, fault]);
  const open = options.length > 0;
  const at = Math.min(active, Math.max(0, options.length - 1));

  const pick = (picked: Suggestion) => {
    if (!word) return;
    const end = Math.min(caret, value.length);
    const made = accept(value, end, word, picked);
    usePromptUi.getState().setEditRefused(!editText(boxRef.current, word.from, end, made.text.slice(word.from, made.caret)));
    setCaret(made.caret);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || !open) return;
    const plain = !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive((at + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
    } else if ((event.key === "Enter" && plain) || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      pick(options[at]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDismissed(true);
    }
  };

  const track = (event: { currentTarget: HTMLTextAreaElement }) => setCaret(event.currentTarget.selectionStart);

  return (
    <div className={`pf${lit ? " lit" : ""}`} ref={wrap}>
      <div className="pf-back" aria-hidden="true">
        <div style={{ transform: `translateY(${-scroll}px)` }}><Highlighted text={value} range={range} /></div>
      </div>
      <textarea
        ref={boxRef}
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        role="combobox"
        aria-haspopup="listbox"
        aria-multiline="true"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? "pf-suggestions" : undefined}
        aria-activedescendant={open ? `pf-option-${at}` : undefined}
        spellCheck={false}
        onChange={(event) => {
          if (!isShownEdit()) {
            typed.current = event.target.value;
            setLit(false);
          }
          setDismissed(false);
          setActive(0);
          setCaret(event.target.selectionStart);
          onChange(event.target.value);
        }}
        onKeyDown={onKeyDown}
        onKeyUp={track}
        onClick={track}
        onSelect={track}
        onScroll={(event) => setScroll(event.currentTarget.scrollTop)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
      {tagsFailed && <div className="pf-fail" role="alert">{t("create.prompt.tagsFailed", { detail: tagsFailed })}</div>}
      {open && (
        <Popover anchor={wrap} className="pf-list" role="listbox" id="pf-suggestions" label={t("create.prompt.suggestions")}>
          {options.map((option, index) => (
            <div key={option.insert} id={`pf-option-${index}`} role="option" aria-selected={index === at} onMouseDown={(event) => { event.preventDefault(); pick(option); }}>
              <span>{option.label}</span>
              <span className="pf-kind">{option.kind === "wildcard" ? t("create.prompt.kindWildcard") : t("create.prompt.kindTag")}</span>
            </div>
          ))}
        </Popover>
      )}
    </div>
  );
}
