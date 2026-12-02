import type { CanvasTab } from "./canvasStore";

type CloseTab = Pick<CanvasTab, "key" | "incarnation" | "generation" | "saved" | "painting" | "pendingStroke"
  | "pendingHistory" | "saving" | "busy" | "transitioning" | "strokeProblem" | "problem">;
type CanvasState = { tabs: Record<string, CloseTab>; opening: boolean; flush(key: string): Promise<boolean> };

export type CanvasCloseBlock = { reason: "stroke" | "pending" | "save" | "timeout"; key?: string; code?: string };

export const liveCanvasStroke = (tab: CloseTab) => tab.painting && !tab.pendingStroke;
const needsFlush = (tab: CloseTab) => Boolean(tab.pendingStroke || tab.pendingHistory || tab.saving || tab.generation !== tab.saved);

function occupied(state: CanvasState): CanvasCloseBlock | null {
  const tabs = Object.values(state.tabs);
  const stroke = tabs.find(liveCanvasStroke);
  if (stroke) return { reason: "stroke", key: stroke.key };
  const busy = tabs.find((tab) => tab.busy || tab.transitioning);
  if (busy) return { reason: "pending", key: busy.key };
  return state.opening ? { reason: "pending" } : null;
}

function saveProblem(tab: CloseTab | undefined, key: string): CanvasCloseBlock {
  return { reason: "save", key, code: (tab?.strokeProblem ?? tab?.problem)?.code };
}

function unsaved(state: CanvasState): CanvasCloseBlock | null {
  const tabs = Object.values(state.tabs);
  const failed = tabs.find((tab) => tab.strokeProblem || tab.problem);
  if (failed) return saveProblem(failed, failed.key);
  const dirty = tabs.find(needsFlush);
  return dirty ? { reason: "pending", key: dirty.key } : null;
}

export function createCanvasCloseGuard(read: () => CanvasState) {
  let pending: Promise<CanvasCloseBlock | null> | undefined;

  async function verify(): Promise<CanvasCloseBlock | null> {
    const start = read();
    const initiallyBlocked = occupied(start);
    if (initiallyBlocked) return initiallyBlocked;
    for (const original of Object.values(start.tabs)) {
      const state = read();
      const blocked = occupied(state);
      if (blocked) return blocked;
      const current = state.tabs[original.key];
      if (current?.incarnation !== original.incarnation) return { reason: "pending", key: original.key };
      if (current.strokeProblem || current.problem) return saveProblem(current, original.key);
      if (needsFlush(current)) {
        try {
          if (await state.flush(current.key)) continue;
        } catch (error) {
          console.error("Art Studio could not flush the canvas while closing", error);
        }
        return saveProblem(read().tabs[current.key], current.key);
      }
    }
    const end = read();
    const blocked = occupied(end) ?? unsaved(end);
    if (blocked) return blocked;
    for (const current of Object.values(end.tabs)) {
      const original = start.tabs[current.key];
      const expected = original && original.generation + (original.pendingStroke ? 1 : 0);
      if (original?.incarnation !== current.incarnation || current.generation !== expected) {
        return { reason: "pending", key: current.key };
      }
    }
    return Object.keys(start.tabs).length === Object.keys(end.tabs).length ? null : { reason: "pending" };
  }

  return () => {
    pending ??= verify().finally(() => { pending = undefined; });
    return pending;
  };
}

const closeRequest = "art:canvas-close-request";
const closeTimeout = "art:canvas-close-timeout";

type DesktopWindow = Window & {
  __TAURI_INTERNALS__?: { invoke<T>(command: string, args: { id: string; ready: boolean }): Promise<T> };
};

function commitLayerField() {
  const field = document.activeElement;
  if (field instanceof HTMLInputElement && field.closest(".cv-property-fields")) field.blur();
}

// An approved check stays valid while the shell decides whether to hide or exit.
function holdInput(): () => void {
  const body = document.body;
  const alreadyInert = body.inert;
  const events = ["keydown", "keyup", "click", "pointerdown", "drop", "input", "change", "submit"];
  const block = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  for (const event of events) window.addEventListener(event, block, true);
  body.inert = true;
  return () => {
    body.inert = alreadyInert;
    for (const event of events) window.removeEventListener(event, block, true);
  };
}

export function listenForCanvasClose(read: () => CanvasState, report: (block: CanvasCloseBlock | null) => void): (() => void) | undefined {
  const desktop = (window as DesktopWindow).__TAURI_INTERNALS__;
  if (!desktop) return;

  const verify = createCanvasCloseGuard(read);
  let active: string | undefined;
  let release: (() => void) | undefined;
  const finish = () => {
    active = undefined;
    release?.();
    release = undefined;
  };
  const onRequest = async (event: Event) => {
    const id = (event as CustomEvent<unknown>).detail;
    if (active !== undefined || typeof id !== "string" || !/^\d+$/.test(id)) return;
    active = id;
    report(null);
    try {
      if (!occupied(read())) commitLayerField();
      let block = await verify();
      if (active !== id) return;
      block ??= occupied(read());
      if (!block) {
        commitLayerField();
        release = holdInput();
        const state = read();
        block = occupied(state) ?? unsaved(state);
      }
      if (block) {
        release?.();
        release = undefined;
        report(block);
      }
      const completed = await desktop.invoke<boolean | null>("canvas_close_reply", { id, ready: !block });
      if (active !== id || completed === null) return;
      finish();
      if (!completed) report({ reason: "timeout" });
    } catch (error) {
      console.error("Art Studio could not reply to the desktop canvas close check", error);
      if (active === id) {
        finish();
        report({ reason: "timeout" });
      }
    }
  };
  const onTimeout = (event: Event) => {
    if (active === undefined || (event as CustomEvent<unknown>).detail !== active) return;
    finish();
    report({ reason: "timeout" });
  };

  window.addEventListener(closeRequest, onRequest);
  window.addEventListener(closeTimeout, onTimeout);
  return () => {
    window.removeEventListener(closeRequest, onRequest);
    window.removeEventListener(closeTimeout, onTimeout);
    finish();
  };
}
