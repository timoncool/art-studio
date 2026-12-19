import { getCoded } from "../../lib/api";
import { art } from "../../lib/art";
import { currentProjectId, currentProjectVersion } from "../projects/current";
import { useEditor } from "./editorStore";

const key = "art-studio:minipaint:source-v1";
const validId = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);

/** Only called for a successfully inserted picture. Never serialize the document, pixels, prompt or paths. */
export function rememberEditorSource(work: string, version: number) {
  const project = currentProjectId();
  if (version !== currentProjectVersion() || useEditor.getState().work !== work ||
    !validId(work) || (project !== null && !validId(project))) return;
  try {
    sessionStorage.setItem(key, JSON.stringify({ work, project }));
  } catch { /* Optional: storage may be disabled. */ }
}

export function forgetEditorSource() {
  try { sessionStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
}

/** Consume once, after project boot. Read only the studio's local installation status and library. */
export async function resumeEditorSource() {
  const editor = useEditor.getState();
  const version = currentProjectVersion();
  const project = currentProjectId();
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return;
    sessionStorage.removeItem(key);
    const navigation = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (navigation?.type !== "reload" || editor.work || raw.length > 400) return;
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== "object" || !("work" in saved) || !validId(saved.work) ||
      !("project" in saved) || saved.project !== project) return;
    const current = () => currentProjectVersion() === version && useEditor.getState() === editor;
    const status = await getCoded<{ installed: boolean }>("/editor/status");
    if (status?.installed !== true || !current()) return;
    const work = await art.work(saved.work);
    if (!current() || work?.id !== saved.work || (work.project ?? null) !== project) return;
    useEditor.setState({ work: saved.work, recovered: true });
  } catch {
    // A stale, deleted or inaccessible source must never fall back to a different picture.
  }
}
