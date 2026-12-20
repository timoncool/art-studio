import { canvasError } from "../canvasApi";

// Fabric owns its live textarea. A canvas consumer must await its commit before
// taking a generation stamp or reading the flattened document.
type Editor = { hasText(): boolean; flush(): Promise<void> };
const editors = new Map<string, Editor>();
const listeners = new Set<() => void>();

export function subscribeInlineText(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyInlineText() {
  for (const listener of listeners) listener();
}

export function bindInlineText(key: string, editor: Editor) {
  editors.set(key, editor);
  notifyInlineText();
  return () => {
    if (editors.get(key) === editor) {
      editors.delete(key);
      notifyInlineText();
    }
  };
}

export function hasInlineText(key: string): boolean {
  return editors.get(key)?.hasText() ?? false;
}

export async function flushInlineText(key: string): Promise<void> {
  const editor = editors.get(key);
  if (!editor) return;
  await editor.flush();
  if (editors.get(key) !== editor) throw canvasError("canvas_stale_action");
}
