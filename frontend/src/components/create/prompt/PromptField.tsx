import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { art, type ModelCard, type PromptAsk } from "../../../lib/art";
import { heard } from "../../../lib/keyStore";
import { PROMPTS_CHANGED, useChanged } from "../../../lib/mcpBridge";
import { currentProjectVersion } from "../../projects/current";
import { historyEntries } from "../../projects/historyStore";
import { useCreate } from "../createStore";
import { LIVE, stepHistory, type HistoryState } from "../promptHistory";
import { accept, suggest, wordAt, type Suggestion, type Tag } from "./autocomplete";
import { errorRange, marked, slices, type Fault } from "./faults";
import { editText, isShownEdit } from "./edit";
import { resolvePromptReferences, type PromptReferenceScope, type ReferenceDiagnostic, type ReferenceSuggestion } from "./layerTokens";
import { usePromptUi } from "./promptUi";
import { loadTags } from "./tagDictionary";
import { useEffectivePromptRequest } from "./usePromptTools";
import Popover from "./Popover";
import "./prompt.css";

const NO_NAMES: string[] = [];
const SAMPLE_DELAY_MS = 350;
const graphemes = new Intl.Segmenter();
type Selection = [start: number, end: number, direction?: HTMLTextAreaElement["selectionDirection"]];
type Traversal = {
  projectVersion: number;
  entries: string[];
  state: HistoryState;
  text: string;
  draftSelection: Selection;
};
const referenceMessages = {
  missing: "create.prompt.referenceMissing",
  ambiguous: "create.prompt.referenceAmbiguous",
  invalid: "create.prompt.referenceInvalid",
} as const satisfies Record<ReferenceDiagnostic["code"], string>;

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
  const hasStylesOrSyntax = Boolean(ask.styles?.length) || /\{[^}]*\||__[a-zA-Z0-9/_-]+__/.test(value);
  if (count === null || (count === undefined && !hasStylesOrSyntax) || (typeof count === "number" && count < 120 && !hasStylesOrSyntax)) return null;
  if (count === undefined) return null;
  return (
    <div className="pf-why mono" role="status">
      <span>{t("create.prompt.charsShort", { length: count.toLocaleString(i18n.language) })}</span>
    </div>
  );
}

function Highlighted({ text, range, diagnostics }: { text: string; range: [number, number] | null; diagnostics: ReferenceDiagnostic[] }) {
  const parts = useMemo(() => {
    const plain = slices(text, range);
    if (diagnostics.length === 0) return plain;
    const combined: typeof plain = [];
    let start = 0;
    for (const part of plain) {
      const end = start + part.text.length;
      if (part.marked) combined.push(part);
      else {
        const ranges = diagnostics.flatMap(({ range: [left, right] }): [number, number][] =>
          right > start && left < end ? [[Math.max(left - start, 0), Math.min(right, end) - start]] : []);
        for (const piece of marked(part.text, ranges)) combined.push({ text: piece.text, kind: part.kind, marked: piece.style });
      }
      start = end;
    }
    return combined;
  }, [text, range, diagnostics]);
  return (
    <>
      {parts.map((part, at) => (part.kind === "text" && !part.marked ? part.text : <span key={at} className={`pf-${part.marked ? "error" : part.kind}`}>{part.text}</span>))}
      {text.endsWith("\n") ? "\n" : ""}
    </>
  );
}

/** The prompt box: a transparent textarea over a mirror that colours the syntax, so typing, undo, IME and selection stay the browser's own. */
export default function PromptField({ boxRef, value, onChange, placeholder, wildcards = NO_NAMES, fault = null, referenceScope }: {
  boxRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  /** The names of the wildcard lists the service has. */
  wildcards?: string[];
  /** A refusal of the text the service found; its position is marked in the text. */
  fault?: Fault | null;
  referenceScope?: PromptReferenceScope;
}) {
  const { t } = useTranslation();
  const translateReference = t as (key: typeof referenceMessages[ReferenceDiagnostic["code"]], options: { reference: string }) => string;
  const diagnosticId = useId();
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
  const traversal = useRef<Traversal | null>(null);
  const pendingSelection = useRef<Selection | null>(null);

  useEffect(() => {
    let alive = true;
    loadTags().then((loaded) => { if (alive) setTags(loaded); }, (problem) => { if (alive) setTagsFailed(problem instanceof Error ? problem.message : String(problem)); });
    return () => { alive = false; };
  }, []);

  useLayoutEffect(() => {
    if (traversal.current?.text !== value) traversal.current = null;
    const box = boxRef.current;
    if (!box) return;
    box.style.height = "0px";
    box.style.height = `${Math.min(box.scrollHeight, 240)}px`;
    if (pendingSelection.current) {
      box.setSelectionRange(...pendingSelection.current);
      pendingSelection.current = null;
    }
  }, [value, boxRef]);

  useEffect(() => {
    if (value === typed.current) return;
    typed.current = value;
    setLit(true);
    const timer = window.setTimeout(() => setLit(false), 900);
    return () => window.clearTimeout(timer);
  }, [value]);

  const references = useMemo(() => referenceScope ? resolvePromptReferences(value, referenceScope) : null, [value, referenceScope]);
  const diagnostics = useMemo(() => references ? references.references.flatMap(({ diagnostic }) => diagnostic ? [diagnostic] : []) : [], [references]);
  const end = Math.min(caret, value.length);
  const completing = focused && !dismissed;
  const reference = completing ? references?.completeAt(end) : null;
  const word = useMemo(() => (completing && !reference ? wordAt(value, end) : null), [completing, reference, value, end]);
  const options = useMemo(() => reference ? reference.options : word ? suggest(word, tags, wildcards) : [], [reference, word, tags, wildcards]);
  const range = useMemo(() => errorRange(value, fault?.position ?? null), [value, fault]);
  const open = options.length > 0;
  const at = Math.min(active, Math.max(0, options.length - 1));

  const pick = (picked: Suggestion | ReferenceSuggestion) => {
    if (picked.kind === "tag" || picked.kind === "wildcard") {
      if (!word) return;
      const made = accept(value, end, word, picked);
      usePromptUi.getState().setEditRefused(!editText(boxRef.current, word.from, end, made.text.slice(word.from, made.caret)));
      setCaret(made.caret);
    } else if (reference) {
      const [from, to] = reference.range;
      const applied = editText(boxRef.current, from, to, picked.insert);
      usePromptUi.getState().setEditRefused(!applied);
      if (applied) setCaret(from + picked.insert.length);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const older = heard(event, "create-feed-prompt-older");
    if (older || heard(event, "create-feed-prompt-newer")) {
      event.stopPropagation();
      if (event.nativeEvent.isComposing || useCreate.getState().mode) return;
      event.preventDefault();
      const box = event.currentTarget;
      const projectVersion = currentProjectVersion();
      const previous = traversal.current?.projectVersion === projectVersion ? traversal.current : null;
      const entries = previous ? previous.entries : historyEntries();
      const step = stepHistory(entries, previous ? previous.state : LIVE, value, older ? "older" : "newer");
      if (!step) return;
      const draftSelection: Selection = previous ? previous.draftSelection : [box.selectionStart, box.selectionEnd, box.selectionDirection];
      const selection: Selection = step.state.cursor < 0 ? draftSelection : [step.text.length, step.text.length];
      traversal.current = step.state.cursor < 0 ? null : { projectVersion, entries, state: step.state, text: step.text, draftSelection };
      setDismissed(true);
      setActive(0);
      setCaret(selection[0]);
      if (step.text === value) box.setSelectionRange(...selection);
      else {
        pendingSelection.current = selection;
        onChange(step.text);
      }
      return;
    }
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
        <div style={{ transform: `translateY(${-scroll}px)` }}><Highlighted text={value} range={range} diagnostics={diagnostics} /></div>
      </div>
      <textarea
        ref={boxRef}
        data-key-area="prompt"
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
        aria-invalid={diagnostics.length ? true : undefined}
        aria-describedby={diagnostics.length ? diagnosticId : undefined}
        spellCheck={false}
        onChange={(event) => {
          traversal.current = null;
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
      {diagnostics.length > 0 && (
        <div id={diagnosticId} className="pf-fail">
          {diagnostics.map(({ code, range: [from, to] }) => (
            <div key={from}>{translateReference(referenceMessages[code], { reference: value.slice(from, to) })}</div>
          ))}
        </div>
      )}
      {open && (
        <Popover anchor={wrap} className="pf-list" role="listbox" id="pf-suggestions" label={t("create.prompt.suggestions")}>
          {options.map((option, index) => (
            <div key={option.insert} id={`pf-option-${index}`} role="option" aria-selected={index === at} onMouseDown={(event) => { event.preventDefault(); pick(option); }}>
              <span>{option.label}</span>
              {option.kind === "wildcard" && <span className="pf-kind">{t("create.prompt.kindWildcard")}</span>}
              {option.kind === "tag" && <span className="pf-kind">{t("create.prompt.kindTag")}</span>}
            </div>
          ))}
        </Popover>
      )}
    </div>
  );
}
