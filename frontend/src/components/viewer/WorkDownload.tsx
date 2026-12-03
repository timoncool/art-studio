import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { art } from "../../lib/art";
import { useEscapeLayer } from "../../lib/escape";

export default function WorkDownload({ id }: { id: string }) {
  const { t } = useTranslation();
  const chooserId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const checkbox = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [withParams, setWithParams] = useState(true);
  const label = t("viewer.download");

  useEscapeLayer(() => {
    setOpen(false);
    trigger.current?.focus();
  }, open, false);

  useLayoutEffect(() => {
    if (open) checkbox.current?.focus();
  }, [open]);

  return (
    <div className="lx-menu-wrap flex" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <button
        ref={trigger}
        type="button"
        className="lx-btn"
        title={label}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? chooserId : undefined}
        onClick={() => {
          setWithParams(true);
          setOpen(!open);
        }}
      >
        <Download size={18} aria-hidden="true" />
      </button>
      {open && (
        <div id={chooserId} className="lx-menu gap-1" role="group" aria-label={label}>
          <label className="flex items-center gap-2 px-2.5 py-2 text-sm">
            <input
              ref={checkbox}
              type="checkbox"
              checked={withParams}
              onChange={(event) => setWithParams(event.currentTarget.checked)}
            />
            {t("viewer.includeParameters")}
          </label>
          <a
            className="rounded-md px-2.5 py-2 text-center text-sm hover:bg-surface-2"
            href={withParams ? art.fileUrl(id) : `${art.fileUrl(id)}?with_params=false`}
            download={`${id}.png`}
          >
            {t("viewer.downloadPng")}
          </a>
        </div>
      )}
    </div>
  );
}
