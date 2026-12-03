import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleHelp } from "lucide-react";

export default function LibrarySearchHelp() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const triggerId = useId();
  const panelId = useId();
  const label = t("library.searchHelp.label");
  const examples = [
    { key: "expression", words: [t("library.searchHelp.expressionExample")], hint: t("library.searchHelp.expressionHint") },
    { key: "date", words: ["from:2026-01-01", "7d"], hint: t("library.searchHelp.dateHint") },
    { key: "seed", words: ["seed:0"], hint: t("library.searchHelp.seedHint") },
    { key: "settings", words: ["steps:20-32", "sampler:euler", "cfg:7.5"], hint: t("library.searchHelp.settingsHint") },
    { key: "size", words: ["size:16:9"], hint: t("library.searchHelp.sizeHint") },
  ];

  return (
    <div className="contents" onKeyDown={(event) => {
      if (!open || event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }}>
      <button
        ref={trigger} id={triggerId} type="button" className={`cr-icon size-11${open ? " on" : ""}`}
        title={label} aria-label={label} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}
      >
        <CircleHelp size={16} aria-hidden="true" />
      </button>
      <div id={panelId} className="col-span-full min-w-0" role="region" aria-labelledby={triggerId} tabIndex={-1} hidden={!open}>
        <ul className="mt-2 grid max-w-3xl gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-sm">
          {examples.map(({ key, words, hint }) => (
            <li key={key} className="min-w-0">
              <div className="flex flex-wrap gap-2">
                {words.map((example) => (
                  <code key={example} className="min-w-0 rounded bg-[var(--color-surface-2)] px-1.5 py-0.5 wrap-anywhere">
                    <bdi>{example}</bdi>
                  </code>
                ))}
              </div>
              <p className="mt-1 text-[var(--color-muted)]">{hint}</p>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
