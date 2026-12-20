import VoiceMicButton from "../create/VoiceMicButton";

type PromptVoiceProps = {
  value: string;
  onChange: (next: string) => void;
  label: string;
  disabled?: boolean;
  fieldKey?: string | number;
  separator?: string;
};

/** Append to the latest field content, not the text from the start of recording. */
export default function PromptVoice({ value, onChange, label, disabled, fieldKey, separator = " " }: PromptVoiceProps) {
  return <VoiceMicButton key={fieldKey} compact label={label} disabled={disabled} onText={spoken => {
    if (disabled || !spoken.trim()) return;
    const separated = separator === "\n" ? value.endsWith("\n") : /\s$/u.test(value);
    onChange(value + (value && !separated ? separator : "") + spoken.trim());
  }} />;
}
