import { useId } from "react";
import { Loader2, type LucideIcon } from "lucide-react";
import Hint from "../Hint";

// A settings table row: icon, title, explanation and a switch (role="switch").
export default function SettingSwitch({ icon: Icon, label, hint, tip, on, busy = false, disabled = false, onToggle }: {
  icon: LucideIcon; label: string; hint: string; tip?: string; on: boolean; busy?: boolean; disabled?: boolean; onToggle: () => void;
}) {
  const labelId = useId();
  const hintId = useId();
  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      <Icon size={15} className="shrink-0 text-[var(--color-accent-2)]" />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium"><span id={labelId}>{label}</span>{tip && <> <Hint text={tip} /></>}</div>
        <div id={hintId} className="text-[11px] leading-snug text-[var(--color-muted)]">{hint}</div>
      </div>
      {busy && <Loader2 size={13} className="shrink-0 animate-spin text-[var(--color-muted)]" />}
      <button type="button" role="switch" aria-checked={on} aria-labelledby={labelId} aria-describedby={hintId}
        onClick={onToggle} disabled={disabled}
        className={`relative w-9 h-5 rounded-full transition-colors shrink-0 disabled:opacity-60 ${on ? "bg-[var(--color-accent-fill)]" : "bg-[var(--color-surface-2)] border border-[var(--color-border)]"}`}>
        <span className={`absolute top-0.5 w-4 h-4 rounded-full transition-all ${on ? "left-[18px] bg-[var(--color-on-accent)]" : "left-0.5 bg-white"}`} />
      </button>
    </div>
  );
}
