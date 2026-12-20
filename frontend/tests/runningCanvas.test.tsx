import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as wire from "../src/lib/art";
import type { ArtJobEvent, QueueTask } from "../src/lib/art";
import { useStore } from "../src/store";
import { useCanvas } from "../src/components/canvas/canvasStore";
import { useCreate } from "../src/components/create/createStore";
import { shownOf } from "../src/components/create/taskViews";
import LaunchWatch from "../src/components/create/LaunchWatch";
import QueueView from "../src/components/queue/QueueView";
import ReturnToLive from "../src/components/queue/ReturnToLive";
import { useQueue } from "../src/components/queue/queueStore";
import { livePicture, useRunningCanvas } from "../src/components/queue/runningCanvas";
import en from "../src/locales/en.json";

const app = createInstance();
let root: Root;
let host: HTMLDivElement;
const listeners = new Map<string, (event: ArtJobEvent) => void>();
const draft = { prompt: "next idea", negative: "smoke", modelId: "my draft", steps: "23", seed: "456", guidance: "4" };
function series(id: string, job = id + "-live", preview = 3): QueueTask {
  return { id, count: 3, status: "running", recipe: { model: "live model", prompt: "original", width: 512, height: 512, steps: 8 },
    units: [
      { index: 0, seed: 1, job_id: id+"-old", status: "done", work: id+"-saved", error: null },
      { index: 1, seed: 2, job_id: job, status: "running", stage: "sampling", step: 4, preview, pct: 50, work: null, error: null },
      { index: 2, seed: 3, job_id: id+"-next", status: "queued", work: null, error: null },
    ] };
}
function Creation() {
  useRunningCanvas();
  return <ReturnToLive narrow={false} />;
}
const current = () => shownOf(useCreate.getState()).unit;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("CSS", { escape: (s: string) => s });
  await app.init({ lng: "en", resources: { en: { translation: en } } });
  useStore.setState({ section: "queue", live: null });
  useCreate.setState(useCreate.getInitialState(), true);
  useCreate.setState(draft);
  useQueue.setState({ tasks: [series("a")], loaded: true, selected: null, panelOpen: false });
  vi.spyOn(wire, "followJob").mockImplementation((id, fn) => {
    listeners.set(id, fn);
    return () => { listeners.delete(id); };
  });
  vi.spyOn(wire.art, "previewFrames").mockResolvedValue({ frames: [{ number: 9, width: 512, height: 512 }] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useCreate.setState(useCreate.getInitialState(), true);
  useQueue.setState(useQueue.getInitialState(), true);
  listeners.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["button", "Enter"])("opens the current job from Queue via %s and keeps the draft", async how => {
  await act(async () => root.render(<I18nextProvider i18n={app}><QueueView /></I18nextProvider>));
  const row = host.querySelector<HTMLElement>("[data-row=a]")!;
  row.scrollIntoView = vi.fn();
  expect(row.textContent).toContain(en.queue.stop);
  expect(row.textContent).toContain(en.queue.details);
  const watch = Array.from(row.querySelectorAll("button")).find(b => b.textContent === en.queue.showCanvas)!;
  expect(watch.disabled).toBe(false);
  await act(async () => {
    if (how === "button") watch.click();
    else host.querySelector(".qu-list")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
  });
  expect(useStore.getState().section).toBe("create");
  expect(useCreate.getState()).toMatchObject({ ...draft, activeTask: "a", activeUnit: 1 });
  expect(current()).toMatchObject({ jobId: "a-live", frame: 3, status: "running" });
  expect(listeners.has("a-old")).toBe(false);
  expect(wire.art.previewFrames).not.toHaveBeenCalled();
});

it("restores a changed job id after restart, follows the next unit and series, respects manual review", async () => {
  await act(async () => root.render(<I18nextProvider i18n={app}><Creation /></I18nextProvider>));
  expect(current()?.jobId).toBe("a-live");
  await act(async () => useQueue.setState({ tasks: [series("a","retry",0)] }));
  expect(current()).toMatchObject({ jobId: "retry", frame: 9, step: 4 });
  expect(listeners.has("a-live")).toBe(false);
  expect(useCreate.getState().tasks).toHaveLength(1);
  act(() => listeners.get("a-next")!({ type: "running" }));
  expect(current()?.jobId).toBe("a-next");
  act(() => useQueue.setState({ tasks: [series("b")] }));
  expect(current()?.jobId).toBe("b-live");
  act(() => useCreate.getState().select("a",0));
  act(() => useQueue.setState({ tasks: [series("c")] }));
  expect(current()?.work).toBe("a-saved");
  act(() => host.querySelector<HTMLButtonElement>("button")!.click());
  expect(current()?.jobId).toBe("c-live");
  expect(useCreate.getState()).toMatchObject(draft);
  act(() => useCreate.getState().select("a",0));
  act(() => root.render(null));
  await act(async () => root.render(<I18nextProvider i18n={app}><Creation /></I18nextProvider>));
  expect(current()?.jobId).toBe("c-live");
});

it("shows the same active job when the editor releases the canvas without another queue event", async () => {
  const opening = useCanvas.getState().opening;
  try {
    useCanvas.setState({ opening: true });
    await act(async () => root.render(<I18nextProvider i18n={app}><Creation /></I18nextProvider>));
    expect(useCreate.getState().activeTask).toBeNull();
    act(() => useCanvas.setState({ opening: false }));
    expect(current()?.jobId).toBe("a-live");
    expect(useCreate.getState()).toMatchObject(draft);
  } finally {
    act(() => useCanvas.setState({ opening }));
  }
});

it.each([true, false])("a late live snapshot may replace the restored canvas only before editing (edited=%s)", async edited => {
  const prior = useCanvas.getState();
  try {
    useCreate.setState({ restoredWork: "restored" });
    useCanvas.setState({
      active: "doc", opening: false, tabs: {
        doc: { doc: { sourceWork: "restored" }, generation: edited ? 1 : 0 } as typeof prior.tabs[string],
      },
    });
    await act(async () => root.render(<I18nextProvider i18n={app}><Creation /></I18nextProvider>));
    expect(current()?.jobId).toBe(edited ? undefined : "a-live");
    expect(useCanvas.getState().active).toBe(edited ? "doc" : null);
  } finally {
    act(() => root.render(null));
    useCanvas.setState(prior, true);
  }
});

it.each(["clean", "edited", "pinned"] as const)("follows the next job past a %s completed result only when passive", async mode => {
  const prior = useCanvas.getState();
  try {
    const finished = {
      index: 0, jobId: "prior-job", seed: 1, status: "done" as const, position: null, stage: null,
      step: 8, steps: 8, pct: 100, frame: 8, work: "prior-work", size: { width: 1024, height: 1024 }, error: null, refusal: {},
    };
    useCreate.setState({
      tasks: [{ id: "prior", model: "m", operation: "create", prompt: "prior", units: [finished] }],
      activeTask: "prior", activeUnit: 0, canvasPinned: mode === "pinned",
    });
    useCanvas.setState({
      active: "doc", opening: false, tabs: {
        doc: { doc: { sourceWork: "prior-work" }, generation: mode === "edited" ? 1 : 0 } as typeof prior.tabs[string],
      },
    });
    await act(async () => root.render(<I18nextProvider i18n={app}><Creation /></I18nextProvider>));
    expect(current()?.jobId).toBe(mode === "clean" ? "a-live" : "prior-job");
    expect(useCanvas.getState().active).toBe(mode === "clean" ? null : "doc");
  } finally {
    act(() => root.render(null));
    useCanvas.setState(prior, true);
  }
});

it("ignores a jobless running placeholder before the current job", async () => {
  const active = series("a");
  active.units[0] = { ...active.units[0], job_id: "", status: "running", work: null };
  useQueue.setState({ tasks: [active] });
  await act(async () => root.render(<I18nextProvider i18n={app}><Creation /></I18nextProvider>));
  expect(current()?.jobId).toBe("a-live");
  expect(host.querySelector("button")).toBeNull();
});

it.each(["cancelled", "error"] as const)("preserves the previous image on %s until a fresh attempt on the same task", async status => {
  const id = "held-" + status;
  useCreate.getState().watchRunning(series(id));
  useCreate.setState({ held: { task: id, work: id + "-saved", size: { width: 512, height: 512 } } });
  listeners.get(id + "-live")!({ type: "cancelled" });
  expect(useCreate.getState().held?.task).toBe(id);
  listeners.get(id + "-next")!(status === "error" ? { type: "error", error: "failed" } : { type: "cancelled" });
  expect(useCreate.getState().held?.task).toBe(id);
  useQueue.setState({ tasks: [series(id, id + "-retry")] });
  await act(async () => root.render(<I18nextProvider i18n={app}><Creation /></I18nextProvider>));
  expect(current()?.jobId).toBe(id + "-retry");
  expect(useCreate.getState().held).toBeNull();
});

it("keeps batch members and prevents a late frame request from rolling progress back", async () => {
  const batch = series("a","fresh",0);
  batch.batch_size = 2;
  batch.units[0].works = ["one","two"];
  batch.units[1].seeds = [11,91];
  useCreate.getState().watchRunning(batch);
  listeners.get("fresh")!({ type:"progress", preview:15 });
  await Promise.resolve();
  expect(current()).toMatchObject({ index:2, seed:11, frame:15 });
  const units = useCreate.getState().tasks[0].units;
  expect(units.map(u => u.work).slice(0,2)).toEqual(["one","two"]);
  expect(units[3]).toMatchObject({ seed:91, frame:15 });
  expect(wire.followJob).toHaveBeenCalledTimes(2);
});

it("reports running queue work in the header without replacing the picture being viewed", async () => {
  expect(livePicture({ ...series("a"), status:"failed" })).toBe(false);
  expect(livePicture({ ...series("a"), grid:"g" })).toBe(false);
  await act(async () => root.render(<I18nextProvider i18n={app}><LaunchWatch /></I18nextProvider>));
  expect(useStore.getState().live?.text).toBeTruthy();
  expect(useCreate.getState().activeTask).toBeNull();
  act(() => useQueue.setState({tasks:[]}));
  expect(useStore.getState().live).toBeNull();
});
