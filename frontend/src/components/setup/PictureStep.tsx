import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import PromptVoice from "../voice/PromptVoice";
import { ImagePlus, Loader2 } from "lucide-react";
import { art, followJob } from "../../lib/art";
import { startExample } from "../../lib/example";

/** The last screen of the first run: one picture from a sample prompt, ending in a finished picture and not in a tour. */
export default function PictureStep({ family, onOpen, onSkip }: { family: string; onOpen: () => void; onSkip: () => void }) {
  const { t } = useTranslation();
  const [prompt, setPrompt] = useState(() => t("firstRun.examplePrompt"));
  const [making, setMaking] = useState(false);
  const [work, setWork] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const create = () => {
    stop.current?.();
    stop.current = null;
    setMaking(true);
    setError(null);
    setWork(null);
    startExample(family, prompt.trim() || t("firstRun.examplePrompt")).then((task) => {
      const unit = task.units[0];
      stop.current = followJob(unit.job_id, (event) => {
        if (event.type === "done") { setWork(event.result.work); setMaking(false); }
        if (event.type === "error") { setError(event.error); setMaking(false); }
        if (event.type === "cancelled") setMaking(false);
      });
    }).catch((e: Error) => { setError(e.message); setMaking(false); });
  };

  return (
    <div className="mt-6 space-y-4">
      <h2 className="text-lg font-bold">{t("firstRun.pictureTitle")}</h2>
      <p className="text-[14px] text-[var(--color-muted)]">{t("firstRun.pictureLead")}</p>
      <div className="flex min-w-0 items-start gap-2">
        <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} disabled={making} aria-label={t("firstRun.pictureTitle")}
          className="min-w-0 flex-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[14px] leading-relaxed" />
        <PromptVoice fieldKey={family} label={t("firstRun.pictureTitle")} disabled={making} value={prompt} onChange={setPrompt} />
      </div>
      {error && <div role="alert" className="rounded-lg border border-[var(--color-warn)]/40 px-3 py-2 text-[13px] text-[var(--color-warn)] break-words">{t("firstRun.pictureFailed", { error })}</div>}
      {work && (
        <figure>
          <figcaption className="mb-2 text-[13px] font-semibold">{t("firstRun.madeTitle")}</figcaption>
          <img src={art.thumbUrl(work, 768)} alt={prompt} className="max-h-[420px] rounded-lg border border-[var(--color-border)]" />
        </figure>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {work ? (
          <>
            <button type="button" onClick={onOpen} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--color-accent-fill)] text-[var(--color-on-accent)] text-sm font-semibold hover:brightness-105">{t("firstRun.openStudio")}</button>
            <button type="button" onClick={create} className="px-3 py-2.5 rounded-lg border border-[var(--color-border)] text-sm text-[var(--color-muted)] hover:text-[var(--color-text)]">{t("firstRun.again")}</button>
          </>
        ) : (
          <>
            <button type="button" onClick={create} disabled={making} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--color-accent-fill)] text-[var(--color-on-accent)] text-sm font-semibold disabled:opacity-40 hover:brightness-105">
              {making ? <Loader2 size={16} className="animate-spin" /> : <ImagePlus size={16} />}{making ? t("firstRun.making") : t("firstRun.create")}
            </button>
            <button type="button" onClick={onSkip} className="px-3 py-2.5 rounded-lg border border-dashed border-[var(--color-border)] text-sm text-[var(--color-muted)] hover:text-[var(--color-text)]">{t("firstRun.skip")}</button>
          </>
        )}
      </div>
    </div>
  );
}
