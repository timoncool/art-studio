import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { accept, suggest, wordAt, type Suggestion, type Tag } from "./autocomplete";
import { tokenize } from "./syntax";
import { loadTags } from "./tagDictionary";
import Popover from "./Popover";
import "./prompt.css";

const NO_NAMES: string[] = [];

function Highlighted({ text }: { text: string }) {
  const tokens = useMemo(() => tokenize(text), [text]);
  return (
    <>
      {tokens.map((token) => {
        const part = text.slice(token.from, token.to);
        return token.kind === "text" ? part : <span key={token.from} className={`pf-${token.kind}`}>{part}</span>;
      })}
      {text.endsWith("\n") ? "\n" : ""}
    </>
  );
}

/** The prompt box: a transparent textarea over a mirror that colours the syntax, so typing, undo, IME and selection stay the browser's own. */
export default function PromptField({ boxRef, value, onChange, placeholder, wildcards = NO_NAMES }: {
  boxRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  /** The names of the wildcard lists the service has; none until its route exists. */
  wildcards?: string[];
}) {
  const { t } = useTranslation();
  const [tags, setTags] = useState<Tag[]>([]);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const [scroll, setScroll] = useState(0);
  const [lit, setLit] = useState(false);
  const typed = useRef(value);
  const pendingCaret = useRef<number | null>(null);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    loadTags().then((loaded) => { if (alive) setTags(loaded); }, (problem) => console.error("[prompt] the tag dictionary was not read:", problem));
    return () => { alive = false; };
  }, []);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = "0px";
    box.style.height = `${Math.min(box.scrollHeight, 240)}px`;
    if (pendingCaret.current !== null) {
      box.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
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
  const open = options.length > 0;
  const at = Math.min(active, Math.max(0, options.length - 1));

  const pick = (picked: Suggestion) => {
    if (!word) return;
    const made = accept(value, Math.min(caret, value.length), word, picked);
    typed.current = made.text;
    pendingCaret.current = made.caret;
    setCaret(made.caret);
    onChange(made.text);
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
        <div style={{ transform: `translateY(${-scroll}px)` }}><Highlighted text={value} /></div>
      </div>
      <textarea
        ref={boxRef}
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? "pf-suggestions" : undefined}
        spellCheck={false}
        onChange={(event) => {
          typed.current = event.target.value;
          setDismissed(false);
          setLit(false);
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
      {open && (
        <Popover anchor={wrap} className="pf-list" role="listbox" label={t("create.prompt.suggestions")}>
          <div id="pf-suggestions" role="presentation">
            {options.map((option, index) => (
              <div key={option.insert} role="option" aria-selected={index === at} onMouseDown={(event) => { event.preventDefault(); pick(option); }}>
                <span>{option.label}</span>
                <span className="pf-kind">{option.kind === "wildcard" ? t("create.prompt.kindWildcard") : t("create.prompt.kindTag")}</span>
              </div>
            ))}
          </div>
        </Popover>
      )}
    </div>
  );
}
