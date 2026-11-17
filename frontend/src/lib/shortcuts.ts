/** The window's shortcuts by action. */
export const SHORTCUTS = {
  palette: "Ctrl+K",
  create: "Ctrl+Enter",
  settings: "Ctrl+,",
  help: "F1",
  fullscreen: "F10",
  shortcuts: "?",
  loraQuick: "Alt+L",
  projects: "Ctrl+P",
} as const;
export type ShortcutId = keyof typeof SHORTCUTS;

const MODIFIERS = new Set(["Control", "Shift", "Alt", "Meta"]);
// a key that types a letter of another alphabet in this layout is named by its place on an English keyboard
const PLACES: Record<string, string> = { Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Backquote: "`", Minus: "-", Equal: "=", Backslash: "\\" };

/** The keys pressed as a combo like "Ctrl+Shift+Z": letters and digits by their place on the keyboard, so any layout
 * gives the same combo; other characters as typed, their Shift already in them. Only modifiers held: null. */
export function comboOf(e: KeyboardEvent): string | null {
  if (MODIFIERS.has(e.key)) return null;
  const letter = /^Key([A-Z])$/.exec(e.code)?.[1] ?? /^Digit(\d)$/.exec(e.code)?.[1];
  const typed = e.key.length === 1 && e.key.charCodeAt(0) > 127 ? PLACES[e.code] ?? e.key : e.key;
  const name = letter ?? (typed === " " ? "Space" : typed);
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey && (letter !== undefined || name.length > 1)) parts.push("Shift");
  parts.push(name.length === 1 ? name.toUpperCase() : name);
  return parts.join("+");
}

const NOT_TEXT = new Set(["checkbox", "radio", "range", "button", "submit", "reset", "color", "file", "image"]);

/** Whether the keys go into text being typed: a text field, a text area or editable text, not a checkbox or a slider. */
export function typingIn(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLInputElement && !NOT_TEXT.has(target.type);
}

export function matches(e: KeyboardEvent, id: ShortcutId): boolean {
  return comboOf(e) === SHORTCUTS[id];
}
