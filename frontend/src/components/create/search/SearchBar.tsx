import type { KeyboardEvent, RefObject } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import type { WorksSearch } from "./searchStore";

type SearchFieldProps = {
  store: WorksSearch;
  inputRef: RefObject<HTMLInputElement | null>;
  onDown?: () => void;
  onEscape?: () => void;
  invalid?: boolean;
  describedBy?: string;
};

export function SearchField({ store, inputRef, onDown, onEscape, invalid, describedBy }: SearchFieldProps) {
  const { t } = useTranslation();
  const words = store((current) => current.state.words);
  const setWords = store((current) => current.setWords);
  const search = store((current) => current.search);

  function clear() {
    setWords("");
    inputRef.current?.focus();
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    let action: (() => void) | undefined;
    switch (event.key) {
      case "Enter": action = () => void search(); break;
      case "ArrowDown": action = onDown; break;
      case "Escape": action = words ? clear : onEscape; break;
    }
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  }

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <input
        ref={inputRef}
        type="text"
        role="searchbox"
        className="cr-input min-w-0 flex-1"
        aria-label={t("create.search.field")}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        placeholder={t("create.search.placeholder")}
        value={words}
        onChange={(event) => setWords(event.currentTarget.value)}
        onKeyDown={handleKey}
      />
      {words && (
        <button type="button" className="cr-icon cr-icon-s" aria-label={t("create.search.clear")} onClick={clear}>
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
