import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderOpen, Play, RotateCcw } from "lucide-react";
import { customName, getVolume, previewCue, setCustomCue, setVolume, type Cue } from "../../lib/sfx";

const formats = [".wav", ".mp3", ".ogg", ".aac", ".m4a", ".flac"];
const actionClass = "grid size-8 shrink-0 place-items-center rounded-md text-[var(--color-muted)] hover:bg-[var(--color-surface)] hover:text-[var(--color-accent)] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]";

function SoundRow({ cue }: { cue: Cue }) {
  const { t } = useTranslation();
  const picker = useRef<HTMLInputElement>(null);
  const [name, setName] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(true);
  const [failure, setFailure] = useState<"load" | "play" | "file" | "save" | null>(null);
  const label = t(`prefs.cue.${cue}`);
  const play = t("prefs.cue.preview", { event: label });
  const choose = t("prefs.cue.choose", { event: label });
  const reset = t("prefs.cue.reset", { event: label });

  useEffect(() => {
    let active = true;
    customName(cue).then(value => {
      if (active) setName(value);
    }).catch(() => {
      if (active) setFailure("load");
    }).finally(() => {
      if (active) setBusy(false);
    });
    return () => { active = false; };
  }, [cue]);

  async function apply(file: File | null) {
    if (file && (!file.size || file.size > 10 * 1024 * 1024 || !formats.some(ext => file.name.toLowerCase().endsWith(ext)))) {
      setFailure("file");
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await setCustomCue(cue, file);
      setName(file?.name ?? null);
    } catch {
      setFailure("save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="group" aria-label={label} aria-busy={busy}>
      <div className="flex items-center gap-1">
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <span>{label}</span>
          <bdi aria-live="polite" className="truncate text-[11px] text-[var(--color-muted)]" title={name ?? undefined}>
            {name === null ? t("prefs.cue.default") : name}
          </bdi>
        </div>
        <button type="button" aria-label={play} title={play} disabled={busy} className={actionClass}
          onClick={() => { setFailure(null); void previewCue(cue).catch(() => setFailure("play")); }}>
          <Play size={15} aria-hidden />
        </button>
        <button type="button" aria-label={choose} title={choose} disabled={busy} className={actionClass} onClick={() => picker.current?.click()}>
          <FolderOpen size={15} aria-hidden />
        </button>
        <input hidden type="file" ref={picker} accept={formats.join(",")} aria-label={choose} onChange={e => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) void apply(file);
        }} />
        <button type="button" aria-label={reset} title={reset} disabled={busy || name === null} className={actionClass}
          onClick={() => void apply(null)}>
          <RotateCcw size={15} aria-hidden />
        </button>
      </div>
      {failure && <p role="alert" className="text-[11px] text-[var(--color-bad)]">{t(`prefs.cue.${failure}`)}</p>}
    </div>
  );
}

export default function SoundSettings() {
  const { t, i18n } = useTranslation();
  const [level, setLevel] = useState(getVolume);
  const id = useId();
  const percent = new Intl.NumberFormat(i18n.language, { style: "percent" }).format(level / 100);
  return (
    <div className="px-3 py-2 text-[12px] sm:pl-10">
      <div className="mb-1 flex flex-wrap items-center gap-x-3">
        <label htmlFor={id}>{t("prefs.cue.volume")}</label>
        <input id={id} type="range" min={0} max={100} value={level} aria-valuetext={percent}
          className="h-7 min-w-16 flex-1 accent-[var(--color-accent)]"
          onChange={e => { const next = e.currentTarget.valueAsNumber; setVolume(next); setLevel(next); }} />
        <span aria-hidden className="mono w-12 text-right text-[11px] tabular-nums">{percent}</span>
      </div>
      <SoundRow cue="send" />
      <SoundRow cue="ready" />
      <SoundRow cue="error" />
      <p className="mt-1 text-[11px] leading-snug text-[var(--color-muted)]">{t("prefs.cue.formats")}</p>
    </div>
  );
}
